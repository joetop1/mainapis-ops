import test from 'node:test';
import assert from 'node:assert/strict';
import {crmebBrandReader} from '../crmeb-brands.mjs';
import {createCatalogLoader,applyCatalog} from '../catalog.mjs';
const tree={status:200,data:[{value:11,label:'品牌系列',children:[{value:99,label:'刚新增的品牌'}]}]};
test('reads unassociated backend brands with hierarchy and authenticates each mall independently',async()=>{
 for(const target of ['crmeb-pro','crmeb-store']){
  const calls=[],base=target==='crmeb-pro'?'https://xlupw.com':'https://www.xlyp.cc';
  const fetcher=async(url,options)=>{calls.push({url,options});assert.equal(options.redirect,'error');return {ok:true,status:200,text:async()=>JSON.stringify(url.endsWith('/brand/list')?tree:{status:200,data:target==='crmeb-pro'?{access_token:'member-access'}:{token:'store-access'}})};};
  const read=crmebBrandReader(target,{appid:'app-'+target,appsecret:'private'},fetcher);
  let publicBrandCalled=false;
  const loader=createCatalogLoader(async url=>{if(url.endsWith('/api/brand'))publicBrandCalled=true;return {status:200,data:[]};},target,read);
  const catalog=await loader();assert.equal(publicBrandCalled,target==='crmeb-store');assert.deepEqual(catalog.brands[1].ids,[11,99]);
  const p={catalog_target:target,brand_ids:[11,99]};assert.equal(applyCatalog(p,catalog),p);
  assert.equal(calls[0].url,base+(target==='crmeb-pro'?'/outapi/access_token':'/outapi/get_token'));
  assert.equal(JSON.parse(calls[0].options.body).appid,'app-'+target);
  assert.equal(calls[1].url,base+'/outapi/brand/list');
  assert.equal(calls[1].options.headers.Authorization,calls[1].options.headers['Authori-zation']);
  await loader(true);assert.equal(calls.length,4);
 }
});
test('store uses native brands when the complete endpoint is absent, preserving verified saved paths',async()=>{
 const read=crmebBrandReader('crmeb-store',{appid:'app',appsecret:'secret'},async(url)=>({ok:!url.endsWith('/brand/list'),status:url.endsWith('/brand/list')?404:200,text:async()=>JSON.stringify({status:200,data:{token:'test'}})}));
 await assert.rejects(read,/读取后台品牌失败：HTTP 404/);
 let brandCalls=0;
 const loader=createCatalogLoader(async url=>{
  if(!url.endsWith('/brand'))return {status:200,data:[]};
  brandCalls++;
  return {status:200,data:[{id:99,brand_name:'已关联品牌'}]};
 },'crmeb-store',read);
 const catalog=await loader();
 assert.equal(catalog.brandError,'');
 assert.equal(catalog.brandSource,'public');
 assert.equal(brandCalls,1);
 assert.deepEqual(catalog.brands[0].ids,[99]);
 const saved={catalog_target:'crmeb-store',brand_ids:[11,99]};
 assert.deepEqual(applyCatalog(saved,catalog,[11,99]).brand_ids,[11,99]);
 assert.throws(()=>applyCatalog(saved,catalog,[12,99]),/品牌路径/);
 assert.deepEqual(applyCatalog({...saved,brand_ids:[99]},catalog).brand_ids,[99]);
 const complete={...catalog,brandSource:'complete',brands:[{id:99,ids:[11,99]}]};
 assert.deepEqual(applyCatalog({...saved,brand_ids:[99]},complete).brand_ids,[11,99]);
 const proCatalog=await createCatalogLoader(async url=>{
  assert.ok(url.endsWith('/api/category'));
  return {status:200,data:[]};
 },'crmeb-pro',read)();
 assert.ok(proCatalog.brandError);
});

test('distinguishes token rejection from protected brand rejection without exposing secrets',async()=>{
 const creds={appid:'app',appsecret:'super-private-secret'};
 const tokenFail=crmebBrandReader('crmeb-pro',creds,async()=>({ok:true,status:200,text:async()=>JSON.stringify({status:400,msg:'appid或appsecret错误 super-private-secret'})}));
 await assert.rejects(tokenFail,e=>e.message.includes('获取访问 Token失败')&&e.message.includes('appid或appsecret错误')&&!e.message.includes(creds.appsecret));
 const brandFail=crmebBrandReader('crmeb-pro',creds,async url=>({ok:true,status:200,text:async()=>JSON.stringify(url.endsWith('/brand/list')?{status:410003,msg:'请登录'}:{status:200,data:{access_token:'jwt-private'}})}));
 await assert.rejects(brandFail,/读取后台品牌失败.*410003.*请登录/);
});
