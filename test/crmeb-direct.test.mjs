import test from 'node:test';
import assert from 'node:assert/strict';
import {openStore} from '../core.mjs';
import {createCrmebRunner} from '../crmeb-direct.mjs';
const id='b790e467-9767-4c68-a5d3-8e30f2a3f23a';
function setup(status='accepted'){const db=openStore(':memory:'),product={catalog_target:'crmeb-store',catalog_connection_id:'mall-a',category_id:1,title:'T',images:['https://example.com/a.jpg'],skus:[{sku:'A',spec:'红',price:5,cost:2,stock:10}],crmeb:{origin:'https://store.example.com',shippingTemplateId:9}};const now=new Date().toISOString();db.prepare('INSERT INTO products VALUES(?,?,?,?,?,?,?,?)').run('p','alice','s',JSON.stringify(product),'approved',1,now,now);db.prepare('INSERT INTO jobs(id,owner,product_id,revision,target,status,token,created,updated,mall_connection_id) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id,'alice','p',1,'crmeb-store',status,'token',now,now,'mall-a');db.prepare('INSERT INTO job_snapshots(job_id,product) VALUES(?,?)').run(id,JSON.stringify(product));return {db,job:db.prepare('SELECT * FROM jobs WHERE id=?').get(id)};}
const response=data=>({ok:true,text:async()=>JSON.stringify(data)});
test('CRMEB创建超时后领取锁保留，重复调度不再次创建',async()=>{
 const {db,job}=setup();let writes=0;
 const runner=createCrmebRunner({db,audit(){},getConnection:()=>({url:'https://store.example.com',appid:'a',appsecret:'secret'}),fetcher:async(url)=>{if(url.endsWith('get_token'))return response({status:200,data:{token:'t'}});if(url.endsWith('/category/1'))return response({status:200,data:{id:1}});writes++;throw Error('timeout');}});
 try{await runner(job);assert.equal(db.prepare('SELECT status FROM jobs').get().status,'unknown');assert.equal(db.prepare('SELECT claimed FROM job_snapshots').get().claimed,1);await runner(job);assert.equal(writes,1);}finally{db.close();}
});
test('CRMEB过期的失败核对不能覆盖后续核对状态',async()=>{
 const {db,job}=setup();let rejectRead,started;const waiting=new Promise(resolve=>started=resolve);
 db.prepare("UPDATE job_snapshots SET claimed=1,candidate_id='18',verification_nonce='old'").run();db.prepare("UPDATE jobs SET status='verifying'").run();
 const runner=createCrmebRunner({db,audit(){},getConnection:()=>({url:'https://store.example.com',appid:'a',appsecret:'secret'}),fetcher:async(url)=>{if(url.endsWith('get_token'))return response({status:200,data:{token:'t'}});started();return new Promise((_,reject)=>rejectRead=reject);}});
 try{const running=runner(job,'verify_draft');await waiting;db.prepare("UPDATE job_snapshots SET verification_nonce='new'").run();db.prepare("UPDATE jobs SET message='new verification'").run();rejectRead(Error('old failure'));await running;assert.equal(db.prepare('SELECT message FROM jobs').get().message,'new verification');}finally{db.close();}
});

const marker='OPS-'+id.replaceAll('-','');
const lookupPath='/outapi/product/list?ops_task_code='+encodeURIComponent(marker);
const detailPath='/outapi/product/18';
const matchedDraft=()=>response({status:200,data:{ops_task_code:marker,matches:[{id:18,code:marker}]}});
const readDraft=payload=>response({status:200,data:{...payload,id:18}});

function storeRunner(db,{lookup=matchedDraft,detail=readDraft}={}){
 const calls=[];
 let payload;
 const run=createCrmebRunner({
  db,
  audit(){},
  getConnection:()=>({url:'https://store.example.com',appid:'a',appsecret:'secret'}),
  async fetcher(url,{method,body,headers}){
   const requested=new URL(url),path=requested.pathname+requested.search;
   assert.equal(requested.origin,'https://store.example.com');
   calls.push({method,path});
   if(path==='/outapi/get_token')return response({status:200,data:{token:'t'}});
   assert.equal(headers.Authorization,'Bearer t');
   if(path==='/outapi/category/1')return response({status:200,data:{id:1}});
   if(path==='/outapi/product'&&method==='POST'){
    payload=JSON.parse(body);
    assert.equal(payload.code,marker);
    assert.equal(payload.is_show,0);
    return response({status:200,msg:'保存商品信息成功'});
   }
   if(path===lookupPath&&method==='GET')return lookup();
   if(path===detailPath&&method==='GET')return detail(payload);
   assert.fail('意外的商城请求：'+method+' '+path);
  }
 });
 return {run,calls};
}

test('CRMEB 多门店创建后按完整任务编码读取并核验实际下架商品',async()=>{
 const {db,job}=setup('dispatching');
 const {run,calls}=storeRunner(db);
 try{
  await run(job);
  assert.deepEqual({...db.prepare('SELECT status,remote_id FROM jobs').get()},{status:'succeeded',remote_id:'18'});
  assert.equal(db.prepare('SELECT claimed FROM job_snapshots').get().claimed,1);
  assert.deepEqual(calls.slice(2),[
   {method:'POST',path:'/outapi/product'},
   {method:'GET',path:lookupPath},
   {method:'GET',path:detailPath}
  ]);
 }finally{db.close();}
});

test('CRMEB 多门店自动核对只接受唯一可靠的匹配，失败仍可人工核对',async t=>{
 const noMatch=data=>response({status:200,data});
 const failedRead=()=>{throw Error('商城读取超时');};
 const cases=[
  ['原生列表未返回任务查询结构',{lookup:()=>noMatch({list:[{id:18,code:marker}]})},false],
  ['查询无结果',{lookup:()=>noMatch({ops_task_code:marker,matches:[]})},false],
  ['查询返回多个匹配',{lookup:()=>noMatch({ops_task_code:marker,matches:[{id:18,code:marker},{id:19,code:marker}]})},false],
  ['查询回显属于另一任务',{lookup:()=>noMatch({ops_task_code:'unrelated',matches:[{id:18,code:marker}]})},false],
  ['返回另一任务的商品编码',{lookup:()=>noMatch({ops_task_code:marker,matches:[{id:18,code:'unrelated'}]})},false],
  ['查询返回无效商品 ID',{lookup:()=>noMatch({ops_task_code:marker,matches:[{id:0,code:marker}]})},false],
  ['查找超时',{lookup:failedRead},false],
  ['详情超时',{detail:failedRead},true],
  ['详情编码与快照不符',{detail:payload=>readDraft({...payload,code:'unrelated'})},true],
  ['详情库存与快照不符',{detail:payload=>readDraft({...payload,attrs:payload.attrs.map(row=>({...row,stock:0}))})},true]
 ];
 for(const [name,options,readDetail] of cases)await t.test(name,async()=>{
  const {db,job}=setup('dispatching');
  const {run,calls}=storeRunner(db,options);
  try{
   await run(job);
   assert.equal(db.prepare('SELECT status FROM jobs').get().status,'awaiting_review');
   assert.equal(db.prepare('SELECT claimed FROM job_snapshots').get().claimed,1);
   assert.deepEqual(calls.slice(2),[
    {method:'POST',path:'/outapi/product'},
    {method:'GET',path:lookupPath},
    ...(readDetail?[{method:'GET',path:detailPath}]:[])
   ]);
  }finally{db.close();}
 });
});

test('CRMEB 多门店迟到的自动核对不覆盖新发起的人工核对',async()=>{
 const {db,job}=setup('dispatching');
 let reply;
 let detailStarted;
 const waiting=new Promise(resolve=>{detailStarted=resolve;});
 const {run}=storeRunner(db,{
  detail(payload){
   return new Promise(resolve=>{
    reply=()=>resolve(readDraft(payload));
    detailStarted();
   });
  }
 });
 try{
  const automatic=run(job);
  await Promise.race([waiting,automatic.then(()=>assert.fail('未开始读取自动核对详情'))]);
  db.prepare("UPDATE job_snapshots SET candidate_id='19',verification_nonce='manual'").run();
  db.prepare("UPDATE jobs SET status='verifying',message='正在核对新商品 ID'").run();
  reply();
  await automatic;
  assert.deepEqual({...db.prepare('SELECT status,message,remote_id FROM jobs').get()},{
   status:'verifying',message:'正在核对新商品 ID',remote_id:''
  });
  assert.deepEqual({...db.prepare('SELECT candidate_id,verification_nonce FROM job_snapshots').get()},{
   candidate_id:'19',verification_nonce:'manual'
  });
 }finally{db.close();}
});
