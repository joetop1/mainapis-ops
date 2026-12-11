import {mallOrigin} from './mall-address.mjs';
// Read-only, fixed upstreams. Credentials and user-supplied URLs are never accepted.
const sources={'crmeb-pro':'https://xlupw.com','crmeb-store':'https://www.xlyp.cc'};
function catalogRows(response){
 if(Number(response?.status)!==200)throw Error('商城返回失败');
 const rows=Array.isArray(response.data)?response.data:response.data?.list;
 if(!Array.isArray(rows)||rows.length>5000)throw Error('商城列表格式不匹配或过大');
 return rows;
}
function options(response,kind){
 const rows=catalogRows(response);
 const result=[],seen=new Set();
 const walk=(nodes,names=[],ids=[],depth=0)=>{
  if(depth>10||result.length>5000)throw Error('商城列表过大');
  for(const row of nodes){
   const id=Number(row.id??row.value),name=String(row[kind==='category'?'cate_name':'brand_name']??row.label??'').trim();
   if(!Number.isSafeInteger(id)||id<=0||!name||seen.has(id))throw Error('商城列表 ID 或名称无效');
   seen.add(id);const path=[...names,name],pathIds=[...ids,id];
   result.push({id,name,label:path.join(' / '),ids:pathIds});
   if(Array.isArray(row.children))walk(row.children,path,pathIds,depth+1);
  }
 };walk(rows);return result;
}

function storeCategoryOptions(response){
 const nodes=new Map(),roots=[];
 for(const row of catalogRows(response)){
  const id=Number(row.id),pid=Number(row.pid);
  if(row.pid==null||!Number.isSafeInteger(id)||id<=0||!Number.isSafeInteger(pid)||pid<0||pid===id||nodes.has(id)){
   throw Error('商城分类父级或 ID 无效');
  }
  nodes.set(id,{id,pid,cate_name:row.cate_name,children:[]});
 }
 for(const node of nodes.values()){
  if(node.pid===0)roots.push(node);
  else nodes.get(node.pid)?.children.push(node);
 }
 const result=options({status:200,data:roots},'category');
 if(nodes.size&&!result.length)throw Error('商城分类缺少可见的顶级分类');
 return result;
}

export function createCatalogLoader(fetchJSON,target='crmeb-pro',fetchBrands=null,origin=null,fetchStoreCategories=null){
 const base=origin?mallOrigin(origin):sources[target];if(!base)throw Error('不支持的商城');
 const store=target==='crmeb-store';
 const publicOptions=async(kind)=>options(await fetchJSON(base+'/api/'+kind),kind);
 const readCategories=async()=>{
  if(store&&fetchStoreCategories){
   try{return {rows:storeCategoryOptions(await fetchStoreCategories()),source:'outapi'};}
   catch{/* Public categories still work when the account lacks the external read permission. */}
  }
  return {rows:await publicOptions('category'),source:'public'};
 };
 const readBrands=async()=>{
  if(!fetchBrands)return {rows:await publicOptions('brand'),source:'public'};
  if(!store)return {rows:options(await fetchBrands(),'brand'),source:'complete'};
  // The native list supplies associated brands. A complete tree, when available,
  // also validates existing full paths and exposes brands before their first listing.
  const [native,complete]=await Promise.allSettled([
   publicOptions('brand'),
   Promise.resolve().then(()=>fetchBrands(AbortSignal.timeout(10000))).then(response=>options(response,'brand'))
  ]);
  if(complete.status==='fulfilled')return {rows:complete.value,source:'complete'};
  if(native.status==='fulfilled')return {rows:native.value,source:'public'};
  throw native.reason;
 };
 let cache=null,pending=null;
 return async(force=false)=>{
  if(!force&&cache&&Date.now()-cache.time<300000)return cache.value;
  if(pending)return pending;
  pending=(async()=>{
   const [categories,brands]=await Promise.allSettled([readCategories(),readBrands()]);
   const value={target,categories:categories.value?.rows??[],brands:brands.value?.rows??[],categoryError:'',brandError:'',fetched_at:new Date().toISOString()};
   if(categories.status==='rejected')value.categoryError='读取商城分类失败，请稍后刷新；不会使用手工填写的 ID';
   if(brands.status==='rejected')value.brandError='读取商城品牌失败，请稍后刷新；不会使用手工填写的 ID';
   const categoryNotice=categories.value?.source==='outapi'?'分类来自商城官方对外接口。':'分类为商城前台可见分类。';
   const brandNotice=fetchBrands?'品牌来自后台完整的已显示品牌列表，包含未关联商品的新品牌。':'品牌仅包含上架商品使用的品牌。请在连接与配置中设置后台品牌读取连接，以获取新品牌。';
   value.notice=(fetchBrands?'分类为前台可见分类；':'分类为商城前台可见分类；')+brandNotice;
   if(store){
    value.brandSource=brands.value?.source??'';
    value.notice=categoryNotice+(value.brandSource==='public'?'当前品牌来自商城前台接口，仅显示已关联商品分类的品牌。':value.brandSource==='complete'?brandNotice:'');
   }
   if(!value.categoryError&&!value.brandError)cache={time:Date.now(),value};
   return value;
  })();try{return await pending;}finally{pending=null;}
 };
}
export function applyCatalog(product,catalog,savedBrandIds){
 if((product.catalog_target||'crmeb-pro')!==catalog.target)throw Error('分类品牌与商品所属商城不匹配');
 if(product.category_id){
  if(catalog.categoryError)throw Error(catalog.categoryError);
  const category=catalog.categories.find(x=>x.id===product.category_id);
  if(!category)throw Error('所选商城分类已不可用，请刷新分类重新选择');
  product.category=category.label;product.catalog_target=catalog.target;
 }
 if(product.brand_ids?.length){
  if(catalog.brandError)throw Error(catalog.brandError);
  const brand=catalog.brands.find(x=>x.id===product.brand_ids.at(-1));
  if(!brand)throw Error('所选商城品牌已不可用，请刷新品牌重新选择');
  const selected=JSON.stringify(product.brand_ids);
  if(selected===JSON.stringify(brand.ids))return product;
  if(catalog.target==='crmeb-store'){
   if(catalog.brandSource==='public'&&selected===JSON.stringify(savedBrandIds))return product;
   if(catalog.brandSource==='complete'&&product.brand_ids.length===1){
    product.brand_ids=[...brand.ids];
    return product;
   }
  }
  throw Error('所选商城品牌路径已变更，请刷新品牌重新选择');
 }
 return product;
}
export {options as parseCatalogOptions};
