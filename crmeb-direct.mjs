import {fetchCrmebToken} from './crmeb-auth.mjs';
import {buildOfficialProduct,officialCreateReceipt,verifyOfficialProduct} from './crmeb-official.mjs';
import {buildStoreProduct,verifyStoreProduct} from './crmeb-store.mjs';
import {mallOrigin,mallDispatcher} from './mall-address.mjs';

function productReader(origin,token,fetcher){
 return async(path,body,timeout=30000)=>{
  const bearer='Bearer '+token;
  const response=await fetcher(origin+path,{
   method:body===undefined?'GET':'POST',
   headers:{Authorization:bearer,'Authori-zation':bearer,Accept:'application/json',...(body===undefined?{}:{'Content-Type':'application/json'})},
   ...(body===undefined?{}:{body:JSON.stringify(body)}),
   redirect:'error',dispatcher:mallDispatcher,signal:AbortSignal.timeout(timeout)
  });
  const text=await response.text();
  if(!response.ok||text.length>2e6)throw Error('商城请求失败');
  return JSON.parse(text);
 };
}

// Look up an acknowledged creation and verify the stored draft through official detail.
// A failed lookup leaves the original receipt available for manual verification.
export async function reconcileCrmebCreation({db,job,getConnection,audit,fetcher=fetch,request}){
 try{
  if(!['crmeb-pro','crmeb-store'].includes(job.target))return false;
  const snapshot=db.prepare('SELECT * FROM job_snapshots WHERE job_id=?').get(job.id);
  if(!snapshot?.claimed||snapshot.verification_nonce)return false;
  const product=JSON.parse(snapshot.product),config=product.crmeb;
  const marker='OPS-'+job.id.replaceAll('-','');
  const pending=db.prepare("SELECT updated FROM jobs WHERE id=? AND status='awaiting_review'").get(job.id);
  if(!pending||!config||!/^OPS-[0-9a-f]{32}$/.test(marker))return false;
  if(!request){
   const connection=getConnection(job),origin=mallOrigin(connection.url);
   if(mallOrigin(config.origin)!==origin)return false;
   request=productReader(origin,await fetchCrmebToken(job.target,connection,fetcher),fetcher);
  }
  const list=await request('/outapi/product/list?ops_task_code='+encodeURIComponent(marker),undefined,8000);
  const matches=list?.data?.matches;
  if(Number(list?.status)!==200||list.data?.ops_task_code!==marker||!Array.isArray(matches)||matches.length!==1||matches[0]?.code!==marker)return false;
  const candidate=String(matches[0].id);
  if(!/^[1-9][0-9]{0,14}$/.test(candidate))return false;
  const detail=await request('/outapi/product/'+candidate,undefined,8000);
  const verify=job.target==='crmeb-store'?verifyStoreProduct:verifyOfficialProduct;
  const result=verify(detail,{product,marker,candidate_id:candidate},config);
  if(result.status!=='succeeded'||result.remote_id!==candidate)return false;
  const changed=db.prepare(`
   UPDATE jobs SET status='succeeded',message=?,remote_id=?,updated=?
   WHERE id=? AND status='awaiting_review' AND updated=?
     AND EXISTS (
      SELECT 1 FROM job_snapshots WHERE job_id=jobs.id AND claimed=1 AND verification_nonce=''
     )
  `).run(result.message,candidate,new Date().toISOString(),job.id,pending.updated).changes;
  if(changed)audit(job.owner,'job.succeeded',job.id);
  return Boolean(changed);
 }catch{return false;}
}

export function createCrmebRunner({db,getConnection,audit,fetcher=fetch}){
 const update=(job,status,message,remote='')=>{db.prepare('UPDATE jobs SET status=?,message=?,remote_id=?,updated=? WHERE id=?').run(status,message.slice(0,500),remote,new Date().toISOString(),job.id);audit(job.owner,'job.'+status,job.id);};
 return async(job,action='publish_draft')=>{
  let writing=false,verificationNonce;
  try{
   const connection=getConnection(job),snapshot=db.prepare('SELECT * FROM job_snapshots WHERE job_id=?').get(job.id);if(!snapshot)throw Error('缺少任务快照');
   verificationNonce=snapshot.verification_nonce;
   const product=JSON.parse(snapshot.product),config=product.crmeb;
   if(!config||mallOrigin(config.origin)!==mallOrigin(connection.url))throw Error('商城地址与任务快照不一致');
   const lease={product,marker:'OPS-'+job.id.replaceAll('-',''),candidate_id:snapshot.candidate_id};
   const token=await fetchCrmebToken(job.target,connection,fetcher);
   const request=productReader(mallOrigin(config.origin),token,fetcher);
   if(action==='verify_draft'){
    if(!/^[1-9][0-9]{0,14}$/.test(lease.candidate_id))throw Error('商品 ID 无效');
    const response=await request('/outapi/product/'+lease.candidate_id);
    if(db.prepare('SELECT verification_nonce FROM job_snapshots WHERE job_id=?').get(job.id)?.verification_nonce!==snapshot.verification_nonce)return;
    const result=(job.target==='crmeb-store'?verifyStoreProduct:verifyOfficialProduct)(response,lease,config);update(job,result.status,result.message,result.status==='succeeded'?lease.candidate_id:result.remote_id||lease.candidate_id);return;
   }
   if(snapshot.claimed)throw Error('创建操作已领取，请核对原商品，禁止重复创建');
   const payload=(job.target==='crmeb-store'?buildStoreProduct:buildOfficialProduct)(lease,config);
   if(job.target==='crmeb-store'){
    const checked=await request('/outapi/category/'+product.category_id);if(Number(checked.status)!==200||Number(checked.data?.id)!==product.category_id)throw Error('商城授权或分类校验失败，未创建商品');
   }
   if(!db.prepare('UPDATE job_snapshots SET claimed=1 WHERE job_id=? AND claimed=0').run(job.id).changes)return;
   writing=true;audit(job.owner,'job.claim_create',job.id);
   const result=officialCreateReceipt(await request('/outapi/product',payload));update(job,result.status,result.message);
   if(result.status==='awaiting_review')await reconcileCrmebCreation({db,job,audit,request});
  }catch(error){
   const verifying=action==='verify_draft';if(verifying&&db.prepare('SELECT verification_nonce FROM job_snapshots WHERE job_id=?').get(job.id)?.verification_nonce!==verificationNonce)return;
   update(job,writing?'unknown':verifying?'awaiting_review':'unknown',writing?'创建结果未确认，请按任务编码核对商城，禁止重复创建':String(error.message),verifying?db.prepare('SELECT candidate_id FROM job_snapshots WHERE job_id=?').get(job.id)?.candidate_id||'':'');
  }
 };
}
