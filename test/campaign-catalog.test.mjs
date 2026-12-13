import {test} from 'node:test';
import assert from 'node:assert/strict';
import {campaignCatalog,campaignProduct} from '../campaign-catalog.mjs';
import {setupCampaign} from '../public/campaign.js';

const product={id:18,store_name:'旧商品',spec_type:1,attrs:[{unique:'a',detail:{颜色:'红'},cost:'4',stock:'3',price:'12'},{unique:'b',detail:{颜色:'白'},stock:5}]};
for(const system of ['crmeb-pro','crmeb-store'])test(system+' 读取未发布过的商城商品，隔离工作空间并容许单件详情失败',async()=>{
 const api=campaignCatalog({connection(owner,id){
  assert.equal(owner,'team');if(id!=='m')throw Error('无权访问');
  return {system,credentials:{appid:'a',appsecret:'s'}};
 },fetcher:async(url,options)=>{
  if(url.includes('token'))return Response.json({status:200,data:{token:'test'}});
  assert.equal(options.method,'GET');
  if(url.includes('list?')){
   assert.equal(new URL(url).searchParams.get('store_name'),'旧');
   return Response.json({status:200,data:{list:[{id:18},{id:19}],count:2}});
  }
  return Response.json({status:200,data:{productInfo:product}});
 }});
 await assert.rejects(api.list('team','other',{}),/无权/);
 const result=await api.list('team','m',{q:'旧'});
 assert.deepEqual(result.skipped,[19]);
 assert.deepEqual(result.products[0].skus.map(s=>[s.spec,s.cost,s.stock]),[['红',4,3],['白',null,5]]);
 assert.deepEqual((await api.list('team','m',{ids:'18'})).products,result.products);
});
test('跨来源选品，翻页和重新搜索保留原选项，临时成本参与试算',async t=>{
 const nodes=new Map();
 const $=id=>{
  if(!nodes.has(id))nodes.set(id,{parentElement:{},value:'',classList:{toggle(){}},replaceChildren(){this.value=''},addEventListener(){},setAttribute(){}});
  return nodes.get(id);
 };
 globalThis.Option=class {};
 t.after(()=>delete globalThis.Option);
 const panel=setupCampaign({$,esc:String,malls:()=>[{id:'m',name:'店',type:'crmeb-store'}],mallName:()=>'店',
 products:()=>[{id:'p',title:'采集商品',skus:[{sku:'a',cost:10}]}],
 api:async path=>{
  const page=Number(new URL(path,'https://example.org').searchParams.get('page'));
  return {page,total:11,limit:10,products:[campaignProduct({...product,id:17+page},'m')]};
 }});
 $('#campaignPrice').value='100';
 panel.open();
 const select=id=>$('#campaignRows').onchange({target:{checked:true,dataset:{campaignRow:String(id)}}});
 select(0);
 $('#campaignSource').value='m';await $('#campaignSource').onchange();
 select(2);
 $('#campaignSelected').oninput({target:{dataset:{cost:'2'},value:'6'}});
 await $('#campaignNext').onclick();
 select(3);
 await $('#campaignLoad').onclick();
 assert.match($('#campaignResult').textContent,/80.00/);
 assert.match($('#campaignCount').textContent,/已选 3/);
 await $('#campaignLoad').onclick();
 $('#campaignSource').value='';await $('#campaignSource').onchange();
 assert.match($('#campaignRows').innerHTML,/checked/);
 assert.match($('#campaignSelected').innerHTML,/旧商品/);
});
