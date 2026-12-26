import {specificationMatrix} from './specifications.js';
import {normalizeProductAttributes} from './product-attributes.js';

const shape='(?:圆形|心形|爱心形|方形|椭圆形|三角形|星形|圆款|心型|圆型)';
const sizeShape=new RegExp('^(\\d+(?:\\.\\d+)?\\s*(?:cm|mm|厘米|毫米)?)\\s*('+shape+')$','i');
const types=[
 ['形状',new RegExp('^'+shape+'$')],
 ['包装',/^(?:布袋|绒袋|袋装|裸装|简装|盒装|礼盒装?|纸盒|彩盒|独立包装|无包装|OPP袋|塑封)$/i],
 ['容量',/^\d+(\.\d+)?\s*(ml|l|毫升|升)$/i],
 ['重量',/^\d+(\.\d+)?\s*(kg|g|mg|克|千克|公斤|斤)$/i],
 ['数量',/^\d+\s*(个|支|盒|袋|片|件|瓶|对|包|只|套)装?$/],
 ['尺码',/^(?:[2-9]?X{0,4}[SL]|M|均码|[大中小]码)$/i],
 ['尺寸',/^\d+(\.\d+)?\s*(mm|cm|m|寸|英寸|厘米|毫米|米)$/i],
 ['颜色',/^(?:.{0,10}色|水钻随机|随机|[浅深亮暗酒玫天宝墨粉藏橘奶卡其香槟荧光湖军]*[红蓝绿紫灰黄白黑粉橙棕金银咖青]|透明|卡其|香槟|red|black|white|blue|green|pink)$/i]
];
function split(value){
 return value.trim().split(/\s*[-－—|｜/、,，;；_>】【]+\s*|\s+(?=\S)/u)
  .filter(Boolean).flatMap(v=>{
   const m=sizeShape.exec(v);
   return m?m.slice(1):[v];
  });
}
const kind=v=>types.find(([,pattern])=>pattern.test(v))?.[0];
// Do not infer millimetres from the diameter mark alone.
export const bareDiameter=v=>/^φ\d+(?:\.\d+)?$/.test(v);
function diameterRow(spec){
 const raw=spec.normalize('NFKC').replace(/[\s\-－—_、/|｜【】]+/g,'');
 const m=/^(.*?)(?:[φΦϕØø⌀∅]|直径)(\d+(?:\.\d+)?)(毫米|厘米|mm|cm)?(.*)$/iu.exec(raw);
 if(!m)return null;
 const unit=({'毫米':'mm','厘米':'cm'})[m[3]]||m[3]?.toLowerCase()||'';
 const rest=m[1]+m[4];
 const colors='(?:玫瑰金色?|香槟金色?|古铜色?|枪灰色?|银色?|金色?|黑色?|白色?|红色?|蓝色?|紫色?|粉色?|绿色?|彩色|透明色?|[深浅][红蓝紫绿灰]色?)';
 const a=new RegExp('^('+colors+')([A-Za-z]?环)$').exec(rest);
 const b=new RegExp('^([A-Za-z]?环)('+colors+')$').exec(rest);
 if(!a&&!b)return null;
 return [a?a[1]:b[2],'φ'+m[2]+unit,a?a[2]:b[1]];
}
export function propose(rows,names=[]){
 if(!rows.length||rows.some(r=>!r.spec?.trim()))throw Error('请先补全每行原规格');
 if(names.length>1&&rows.every(r=>r.spec_values?.length===names.length&&r.spec_values.every(v=>v.trim()&&split(v).length===1))){
  return {names:names.slice(),rows:rows.map(r=>r.spec_values.slice())};
 }
 if(names.length<=1){
  const parsed=rows.map(r=>diameterRow(r.spec)),missing=parsed.filter(v=>!v).length;
  if(missing<=rows.length/4)return {names:['颜色','直径','款式'],rows:parsed.map(v=>v||['','','']),
   advice:missing?'有 '+missing+' 行未识别，请对照左侧原文补齐空格。':'已按颜色和直径对齐，请核对原文中的单位和款式。'};
 }
 const tokens=rows.map(r=>r.spec_values?.every(v=>v.trim())?r.spec_values.flatMap(split):split(r.spec));
 const width=tokens[0].length;
 const fallback=()=>({names:names.length?names.slice():['规格'],rows:rows.map(r=>names.length?r.spec_values.slice():[r.spec]),uncertain:true});
 if(!width||width>5||tokens.some(r=>r.length!==width))return fallback();
 const kinds=tokens.map(r=>r.map(kind));
 // Reorder differently written rows only if every attribute is unambiguous.
 const first=kinds[0];
 if(first.every(Boolean)&&new Set(first).size===width&&kinds.every(r=>first.every(k=>r.includes(k)))){
  return {names:first,rows:tokens.map((r,i)=>first.map(k=>r[kinds[i].indexOf(k)]))};
 }
 let uncertain=false;
 const headers=first.map((label,i)=>{
  if(label&&kinds.every(row=>row[i]===label))return label;
  if(kinds.every(row=>row[i+1]==='形状')&&tokens.every(row=>/^\d+(\.\d+)?$/.test(row[i])))return '尺寸';
  if(names.length===width&&names.length>1)return names[i];
  uncertain=true;
  return '规格'+(i+1);
 });
 if(new Set(headers).size!==width)return fallback();
 return {names:headers,rows:tokens,uncertain};
}

export function columns(plan){
 return plan.names.map((name,i)=>{
  const values=plan.rows.map(r=>r[i]);
  return {name,values,extract:new Set(values).size===1&&plan.rows.length>1&&plan.rows.some(r=>r.some((v,j)=>v!==plan.rows[0][j]))};
 });
}
export function organize(skus,cols,attributes){
 const active=cols.filter(c=>!c.extract),extra=[];
 if(!active.length)throw Error('至少保留一个规格维度');
 if(cols.some(c=>c.values.length!==skus.length))throw Error('SKU 数量发生变化，请重新整理');
 const names=cols.map(c=>c.name.trim());
 if(new Set(names).size!==names.length||names.some(n=>!n||/[,，]/.test(n)))throw Error('规格名称不能为空、重复或含逗号');
 for(const c of cols.filter(c=>c.extract)){
  const name=c.name.trim(),value=c.values[0].trim();
  if(!value||c.values.some(v=>v.trim()!==value))throw Error('只有所有 SKU 相同的值才能移至商品参数');
  if(attributes.some(a=>a.name===name&&a.value!==value))throw Error('商品参数「'+name+'」已有其他值，请改名或保留为规格');
  if(!normalizeProductAttributes([{name,value}]).length)throw Error('请修改参数名称或保留为规格');
  if(!attributes.some(a=>a.name===name))extra.push({name,value});
 }
 normalizeProductAttributes([...attributes,...extra]);
 const spec_names=active.map(c=>c.name.trim());
 const next=skus.map((s,i)=>{
  const spec_values=active.map(c=>c.values[i].trim());
  return {...s,spec_values,spec:spec_values.join(' / ')};
 });
 specificationMatrix({spec_names,skus:next});
 return {spec_names,skus:next,extra};
}
