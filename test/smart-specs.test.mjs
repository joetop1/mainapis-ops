import test from 'node:test';
import assert from 'node:assert/strict';
import {propose,columns,organize} from '../public/smart-specs.js';
import {splitWithAI} from '../smart-specs-ai.mjs';
import {validateProduct} from '../core.mjs';
import {buildStoreProduct} from '../crmeb-store.mjs';
const rows=['1.8圆形-深紫-布袋','2.2圆形-水钻随机-布袋','1.8心形-深紫-布袋','2.2心形-粉色-布袋'].map((spec,i)=>({
 spec,sku:'SKU'+i,stock:10-i,price:20+i,cost:[2.71,2.76,3.23,3.52][i],image:'https://example.com/'+i+'.jpg'
}));
test('混合文字转为真实组合，移出包装，换列后保存和多门店发布仍逐行对应',()=>{
 const cols=columns(propose(rows));
 assert.deepEqual(cols.map(c=>c.name),['尺寸','形状','颜色','包装']);
 const {spec_names,skus,extra}=organize(rows,[cols[2],cols[0],cols[1],cols[3]],[]);
 assert.deepEqual(extra,[{name:'包装',value:'布袋'}]);
 assert.deepEqual(skus[1].spec_values,['水钻随机','2.2','圆形']);
 const product=validateProduct({source_url:'https://detail.1688.com/offer/988758717088.html',title:'示例',category:'分类',category_id:1,catalog_target:'crmeb-store',images:[rows[0].image],spec_names,skus,attributes:extra});
 const out=buildStoreProduct({product,marker:'OPS-'+'a'.repeat(32)},{shippingTemplateId:9});
 assert.deepEqual(out.attrs.map(s=>[s.code,s.cost,s.stock,s.price,s.pic]),rows.map(s=>[s.sku,s.cost,s.stock,s.price,s.image]));
 assert.equal(out.items[0].detail.length,3);
});
test('规格值归类、调序、去重与冲突拦截',()=>{
 const data=['红色-M-盒装','L-蓝色-盒装'].map(spec=>({spec}));
 const cols=columns(propose(data));
 assert.deepEqual(cols[0].values,['红色','蓝色']);
 assert.throws(()=>organize(data,cols,[{name:'包装',value:'袋装'}]),/已有其他/);
 assert.deepEqual(organize(data,cols,[{name:'包装',value:'盒装'}]).extra,[]);
 cols[0].values[1]='红色';cols[1].values[1]='M';
 assert.throws(()=>organize(data,cols,[]),/重复/);
});
test('保留自定义列、非规则文字和产品来源',()=>{
 const data=[{spec:'A-B',source:{sku:'123'}},{spec:'X'}];
 const cols=columns(propose(data));
 assert.deepEqual(organize(data,cols,[]).skus[0].source,data[0].source);
 assert.deepEqual(propose([{spec:'红色 / 50ml',spec_values:['红色','50ml']}],['外观','净含量']).names,['外观','净含量']);
 assert.deepEqual(propose([{spec:'50ml-100g'}]).names,['容量','重量']);
});
test('AI 只收到原文，拒绝增补、少行与换行',async()=>{
 const specs=['经典蓝','轻盈绿'];
 for(const [i,values] of [[['经典','蓝'],['轻盈','绿']],[['经典','蓝']], [['经典','蓝'],['轻盈','绿色']],[['轻盈','绿'],['经典','蓝']]].entries()){
  let sent;
  const result=splitWithAI({actor:String(i),input:{specs,cost:88},config:{},fetchImpl:async(url,o)=>{
   sent=JSON.parse(o.body).messages[1].content;
   return Response.json({choices:[{message:{content:JSON.stringify({names:['款式','颜色'],rows:values})}}]});
  }});
  if(i===0)assert.deepEqual((await result).rows,values);
  else await assert.rejects(result,/保留/);
  assert.deepEqual(JSON.parse(sent),specs);
 }
});

test('24 行 C 环混写按 SKU 对齐，单位须确认，重复组合拦截',()=>{
 const rows=['黑色','玫瑰金','银色','金色'].flatMap((color,j)=>[25,28,30,32,35,40].map(d=>({
  sku:color+d,spec:j<2?'C环φ'+d+'-'+color:color+'C环Φ'+d+'mm',price:d,cost:j,stock:80,image:color+'.jpg'
 })));
 const cols=columns(propose(rows,['规格']));
 assert.deepEqual(cols.map(c=>c.name),['颜色','直径','款式']);
 assert.equal(cols[1].values[2],'φ30');
 assert.equal(cols[1].values[14],'φ30mm');
 const result=organize(rows,cols,[]);
 assert.deepEqual(result.extra,[{name:'款式',value:'C环'}]);
 assert.deepEqual(result.skus.map(({spec,spec_values,...rest})=>rest),rows.map(({spec,...rest})=>rest));
 const partial=propose([...rows,{spec:'另款待确认'}]);
 assert.deepEqual(partial.rows.at(-1),['','','']);
 assert.throws(()=>organize([...rows,{}],columns(partial),[]));
 const duplicate=columns(propose([{spec:'黑色C环φ32mm'},{spec:'C环φ32-黑色'}]));
 duplicate[1].values[1]='φ32mm';
 assert.throws(()=>organize([{},{}],duplicate,[]),/重复/);
});
test('AI 可按属性调序，不得替换直径或补写单位',async()=>{
 for(const size of ['φ32','φ35','φ32mm']){
  const answer=splitWithAI({actor:'diameter'+size,config:{},input:{specs:['C环φ32-黑色','银色C环φ35mm']},
   fetchImpl:async()=>Response.json({choices:[{message:{content:JSON.stringify({names:['颜色','款式','直径'],rows:[['黑色','C环',size],['银色','C环','φ35mm']]})}}]})});
  if(size==='φ32')assert.equal((await answer).rows[0][0],'黑色');
  else await assert.rejects(answer,/第 1 行/);
 }
});
