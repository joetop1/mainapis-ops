import {fetchCrmebToken} from './crmeb-auth.mjs';
import {mallOrigin,mallDispatcher} from './mall-address.mjs';

const number=value=>value!==null&&value!==undefined&&String(value).trim()!==''&&Number.isFinite(Number(value))?Number(value):null;
export function campaignProduct(data,mall){
 const p=data?.productInfo??data;
 if(!p||!Number.isSafeInteger(Number(p.id))||Number(p.id)<1||typeof p.store_name!=='string'||Number(p.is_del||0)!==0)throw Error('商城商品详情无效或已删除');
 const variants=Number(p.spec_type)===1?p.attrs:[Array.isArray(p.attr)?p.attr[0]:p.attr];
 if(!Array.isArray(variants)||!variants.length||variants.some(s=>!s||typeof s!=='object'))throw Error('商城未返回完整规格，无法参与选品');
 return {id:'mall:'+encodeURIComponent(mall)+':'+p.id,title:p.store_name,category:String(p.cate_id??''),images:[p.image||p.slider_image?.[0]||''],skus:variants.map((s,i)=>({variantKey:JSON.stringify([s.unique||s.id||null,s.detail||s.attr_arr||s.suk||i]),sku:String(s.code||s.bar_code||s.unique||s.id||('#'+p.id+'-'+(i+1))),spec:Object.values(s.detail||s.attr_arr||{}).join(' / ')||s.suk||'默认',cost:number(s.cost),price:number(s.price),stock:number(s.stock),image:s.pic||s.image||''})),publications:[{status:'succeeded',mall_connection_id:mall,remote_id:String(p.id)}]};
}
export function campaignCatalog({connection,fetcher=fetch}){
 function client(owner,mall){
  if(typeof mall!=='string'||!mall)throw Error('请选择商城');
  const c=connection(owner,mall);
  if(!['crmeb-pro','crmeb-store'].includes(c.system))throw Error('当前商城暂未接入活动选品读取');
  const origin=mallOrigin(c.credentials?.url||(c.system==='crmeb-pro'?'https://xlupw.com':'https://www.xlyp.cc'));
  let token;
  async function read(path){
   const bearer='Bearer '+await(token??=fetchCrmebToken(c.system,c.credentials,fetcher));
   const res=await fetcher(origin+path,{method:'GET',headers:{Authorization:bearer,'Authori-zation':bearer},dispatcher:mallDispatcher,redirect:'error',signal:AbortSignal.timeout(15000)});
   const text=await res.text();if(!res.ok||text.length>8e6)throw Error('商城商品读取失败');
   let result;try{result=JSON.parse(text);}catch{throw Error('商城商品响应无效');}
   if(Number(result.status)!==200)throw Error('商城拒绝读取商品，请核对对外商品接口权限');return result.data;
  }
  const detail=async id=>{if(!/^[1-9][0-9]{0,14}$/.test(String(id)))throw Error('商品ID无效');const p=campaignProduct(await read('/outapi/product/'+id),mall);if(p.id!=='mall:'+encodeURIComponent(mall)+':'+id)throw Error('商城读回商品ID不符');return p;};
  return {read,detail};
 }
 return {async list(owner,mall,q){
  const page=Number(q.page||1);if(!Number.isSafeInteger(page)||page<1||page>100000)throw Error('页码无效');
  const api=client(owner,mall);
  let ids,total;
  if(q.ids){
   ids=[...new Set(String(q.ids).trim().split(/[,，\s]+/))];
   if(ids.length>10||ids.some(id=>!/^([1-9][0-9]{0,14})$/.test(id)))throw Error('每次请填写 1 至 10 个有效商品 ID');
   total=ids.length;
  }else{
   const data=await api.read('/outapi/product/list?'+new URLSearchParams({page:String(page),limit:'10',store_name:String(q.q||'').slice(0,100)}));
   total=Number(data?.count??data?.total);
   if(!Array.isArray(data?.list)||data.list.length>10||!Number.isSafeInteger(total)||total<0)throw Error('商城商品列表格式无效');
   ids=data.list.map(p=>p.id);
  }
  const products=[],skipped=[];
  for(let i=0;i<ids.length;i+=3){
   const batch=await Promise.allSettled(ids.slice(i,i+3).map(api.detail));
   batch.forEach((r,j)=>r.status==='fulfilled'?products.push(r.value):skipped.push(ids[i+j]));
  }
  return {products,skipped,page:q.ids?1:page,total,limit:10};
 },async find(owner,id){const match=typeof id==='string'&&id.match(/^mall:([^:]+):([1-9][0-9]{0,14})$/);if(!match)throw Error('商城商品ID无效');return client(owner,decodeURIComponent(match[1])).detail(match[2]);}};
}
