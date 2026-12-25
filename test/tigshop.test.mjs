import test from 'node:test';
import assert from 'node:assert/strict';
import {buildTigshopProduct,verifyTigshopProduct,tigshopCreateReceipt} from '../tigshop.mjs';
const lease={marker:'OPS-'+'a'.repeat(32),candidate_id:'10',product:{catalog_target:'tigshop',category_id:1,brand_ids:[2],title:'商品',images:['https://example.com/main.jpg'],skus:[{sku:'a',spec:'红',price:80,cost:40,stock:2,image:'https://example.com/red.jpg'},{sku:'b',spec:'黑',price:160,cost:80,stock:3,image:'https://example.com/black.jpg'}]}};
const shipping={templateId:12};
const fx={sourceCurrency:'CNY',targetCurrency:'EUR',eurPerCny:0.125};
const detail=()=>{const e=buildTigshopProduct(lease,fx,shipping);return {code:0,data:{...e,productId:10,productList:e.productList.map(s=>({...s,skuData:s.attrs.map(a=>({name:a.attrName,value:a.attrValue}))}))}};};
test('maps EUR SKUs and individual images without existing IDs or source mutation',()=>{const before=structuredClone(lease);const e=buildTigshopProduct(lease,fx,shipping);assert.deepEqual(lease,before);assert.equal(e.shopId,0);assert.equal(e.productStatus,0);assert.equal(e.productList[0].skuPrice,'10.00');assert.equal(e.attrList.spe[0].attrList[1].attrPic,lease.product.skus[1].image);assert.equal(e.productList[0].skuId,undefined);assert.equal(e.productStock,5);});
test('verifies actual detail and rejects currency, owner, SKU and image mismatches',()=>{assert.equal(verifyTigshopProduct(detail(),lease,fx,shipping).status,'succeeded');for(const mutate of [d=>d.shopId=1,d=>d.productStatus=1,d=>d.productList[0].skuPrice='80',d=>d.productList[1].skuSn='a',d=>d.attrList.spe[0].attrList[0].attrPic='https://example.com/wrong.jpg']){const r=detail();mutate(r.data);assert.equal(verifyTigshopProduct(r,lease,fx,shipping).status,'awaiting_review');}});
test('creation success never claims verified success',()=>{assert.equal(tigshopCreateReceipt({code:0,data:'商品已添加'}).status,'awaiting_review');assert.equal(tigshopCreateReceipt({code:1001}).status,'unknown');});

test('requires an explicit shipping template',()=>{assert.throws(()=>buildTigshopProduct(lease,fx));const e=buildTigshopProduct(lease,fx,shipping);assert.equal(e.fixedShippingType,2);assert.equal(e.freeShipping,0);assert.equal(e.shippingTplId,12);});
import {readFileSync} from 'node:fs';
test('generated workflow uses independent credentials and preserved snapshot FX',()=>{
 const w=JSON.parse(readFileSync(new URL('../workflows/publish-tigshop.json',import.meta.url)));
 for(const n of w.nodes.filter(n=>['token','create','detail'].includes(n.id))){assert.equal(n.parameters.genericAuthType,'httpHeaderAuth');assert.equal(n.retryOnFail,false);assert.equal(n.parameters.headerParameters.parameters[0].name,'X-ADMIN-TYPE');}
 for(const n of w.nodes.filter(n=>n.type==='n8n-nodes-base.code'))assert.doesNotThrow(()=>new Function(n.parameters.jsCode));
 assert.equal(w.nodes.find(n=>n.id==='webhook').parameters.path,'ops-tigshop');
 assert.match(w.nodes.find(n=>n.id==='prepare').parameters.jsCode,/lease.product.tigshop/);
});
test('zero total stock is rejected before any create request can be claimed',()=>{const empty=structuredClone(lease);for(const sku of empty.product.skus)sku.stock=0;assert.throws(()=>buildTigshopProduct(empty,fx,shipping),/总库存必须大于/);});

test('supplies gallery and SKU thumbnail fields used by the Tigshop admin',()=>{
 const e=buildTigshopProduct(lease,fx,shipping);
 assert.equal(e.picThumb,lease.product.images[0]);
 assert.equal(e.imgList[0].picThumb,lease.product.images[0]);
 for(const [i,a] of e.attrList.spe[0].attrList.entries())assert.equal(a.attrPicThumb,lease.product.skus[i].image);
});
test('Tigshop detail only contains the explicit detail gallery',()=>{const l=structuredClone(lease);l.product.detail_images=['https://example.com/real-detail.jpg'];const payload=buildTigshopProduct(l,fx,shipping);assert.ok(payload.productDesc.includes('real-detail.jpg'));assert.equal(payload.productDesc.includes(l.product.images[0]),false);});
test('Tigshop普通属性独立于SKU，分组写入并核对，历史任务不增加要求',()=>{
 const l=structuredClone(lease);l.product.tigshop_native_attributes=true;l.product.attributes=[{name:'材质',value:'硅胶'},{name:'容量',value:'30ml'},{name:'材质',value:'塑料'}];
 const before=JSON.stringify(l),e=buildTigshopProduct(l,fx,shipping);assert.equal(JSON.stringify(l),before);assert.deepEqual(e.attrList.normal.map(g=>[g.attrName,g.attrList.map(x=>x.attrValue)]),[['材质',['硅胶','塑料']],['容量',['30ml']]]);assert.ok(e.attrList.normal.every(g=>g.attrList.every(x=>x.attrType===0&&x.attributesId===undefined)));assert.deepEqual(e.attrList.spe,buildTigshopProduct(lease,fx,shipping).attrList.spe);
 const response=()=>({code:0,data:{...structuredClone(e),productId:10,productList:e.productList.map(s=>({...s,skuData:s.attrs.map(a=>({name:a.attrName,value:a.attrValue}))}))}});
 assert.equal(verifyTigshopProduct(response(),l,fx,shipping).status,'succeeded');
 for(const change of [d=>d.attrList.normal=[],d=>d.attrList.normal[0].attrList[0].attrValue='错误',d=>d.attrList.normal.reverse(),d=>d.attrList.normal[0].attrList[0].attrType=1]){const r=response();change(r.data);assert.equal(verifyTigshopProduct(r,l,fx,shipping).status,'awaiting_review');}
 delete l.product.tigshop_native_attributes;assert.deepEqual(buildTigshopProduct(l,fx,shipping).attrList.normal,[]);const r=response();delete r.data.attrList.normal;assert.equal(verifyTigshopProduct(r,l,fx,shipping).status,'succeeded');
});

test('Tigshop 参数错误区分名称、内容和字符集，并定位具体参数',()=>{
 for(const [name,value,expected] of [['参数','a'.repeat(121),/第 1 项「参数」：内容有 121 字，最多 120 字/],['参数','材质😀',/第 1 项「参数」：内容含表情或其他四字节字符/],['长'.repeat(61),'硅胶',/名称有 61 字，最多 60 字/]]){
  const l=structuredClone(lease);l.product.tigshop_native_attributes=true;l.product.attributes=[{name,value}];
  assert.throws(()=>buildTigshopProduct(l,fx,shipping),expected);
 }
});

function imageLease(imageFor){
 const l=structuredClone(lease);
 l.product.tigshop={imageLayout:'group-v1'};
 l.product.spec_names=['尺寸','形状','颜色'];
 l.product.skus=[
  ['1.8','圆形','深紫'],['2.2','圆形','深紫'],['1.8','圆形','粉色'],
  ['1.8','心形','深紫'],['2.2','心形','粉色']
 ].map((spec_values,i)=>({spec_values,sku:'sku'+i,price:80+i*8,cost:40+i*8,stock:i+1,image:'https://example.com/'+imageFor(spec_values,i)+'.jpg'}));
 return l;
}
test('椰购优先保持首列，冲突时选单列、最少组合或全部规格，往返逐 SKU 校验',()=>{
 for(const [picture,names] of [
  [r=>r[0],['尺寸','形状','颜色']],
  [r=>r[2],['颜色','尺寸','形状']],
  [r=>r[1]+r[2],['形状 / 颜色','尺寸']],
  [(_,i)=>i,['尺寸 / 形状 / 颜色']]
 ]){
  const l=imageLease(picture),before=structuredClone(l);
  const p=buildTigshopProduct(l,fx,shipping);
  assert.deepEqual(p.attrList.spe.map(g=>g.attrName),names);
  assert.equal(p.productList.length,5);
  for(const [i,s] of p.productList.entries()){
   const entry=p.attrList.spe[0].attrList.find(a=>a.attrValue===s.attrs[0].attrValue);
   assert.equal(entry.attrPic,l.product.skus[i].image);
   assert.deepEqual([s.skuSn,s.skuStock,s.skuPrice,s.costPrice],['sku'+i,i+1,(10+i).toFixed(2),5+i]);
  }
  const response={code:0,data:{...p,productId:10,productList:p.productList.map(s=>({...s,skuData:s.attrs.map(a=>({name:a.attrName,value:a.attrValue}))})).reverse()}};
  assert.equal(verifyTigshopProduct(response,l,fx,shipping).status,'succeeded');
  response.data.attrList.spe[0].attrList[0].attrPic='wrong';
  assert.equal(verifyTigshopProduct(response,l,fx,shipping).status,'awaiting_review');
  assert.deepEqual(l,before);
 }
});
test('旧任务沿用旧规则，超长图片分组禁止截断',()=>{
 const l=imageLease((_,i)=>i);
 delete l.product.tigshop.imageLayout;
 assert.throws(()=>buildTigshopProduct(l,fx,shipping),/同一首级/);
 l.product.tigshop.imageLayout='group-v1';
 for(const s of l.product.skus)s.spec_values[0]+='x'.repeat(95);
 assert.throws(()=>buildTigshopProduct(l,fx,shipping),/缩短/);
});
