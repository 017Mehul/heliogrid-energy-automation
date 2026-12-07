import { randomUUID, timingSafeEqual } from "node:crypto";
import { external, getPool, integrationsAllowed, providers, score } from "./process-lead.js";

const maxAttempts = 4;
const deliveryStatuses = new Set(["sent","updated","created","not_configured"]);
export async function claim(db) {
  const token = randomUUID();
  const result = await db.query(`
    with next_job as (
      select workflow_id, provider from public.automation_integration_outbox
      where (state='pending' and available_at <= now()) or (state='running' and lease_until <= now())
      order by available_at, workflow_id, provider
      limit 1 for update skip locked
    ), claimed as (
      update public.automation_integration_outbox o
        set state='running', attempts=o.attempts+1, claim_token=$1,
            lease_until=now() + interval '90 seconds', updated_at=now()
      from next_job n where o.workflow_id=n.workflow_id and o.provider=n.provider
      returning o.workflow_id, o.provider, o.attempts, o.claim_token
    )
    select c.*, l.name,l.email,l.phone,l.service,l.budget,l.timeline,l.message,l.source,l.mode,l.routing,l.created_at
      from claimed c join public.automation_leads l on l.workflow_id=c.workflow_id
  `,[token]);
  return result.rows[0] || null;
}

export async function settle(db, job, result) {
  const state = result.ok ? "delivered" : result.retryable !== false && job.attempts < maxAttempts ? "pending" : "failed";
  const status = result.ok ? result.status : state === "pending" ? "retry_scheduled" : "failed";
  const client = await db.connect();
  try {
    await client.query("begin");
    // Serialize lead summaries so two providers never overwrite one another.
    await client.query("select workflow_id from public.automation_leads where workflow_id=$1 for update",[job.workflow_id]);
    const change = await client.query(`
      update public.automation_integration_outbox
      set state=$4, result_status=$5, lease_until=null, claim_token=null,
        available_at=now()+make_interval(secs=>$6), updated_at=now()
      where workflow_id=$1 and provider=$2 and claim_token=$3 and state='running'
    `,[job.workflow_id,job.provider,job.claim_token,state,status,state==="pending"?30*2**job.attempts:0]);
    if (change.rowCount === 1) {
      const all = await client.query(`
        select provider,state,coalesce(result_status,'queued') as status
        from public.automation_integration_outbox where workflow_id=$1
      `,[job.workflow_id]);
      const pending=all.rows.some(r=>r.state==="pending"||r.state==="running");
      const failed=all.rows.filter(r=>r.state==="failed").length;
      const finalStatus=pending?"queued":failed?(failed===all.rows.length?"failed":"partial"):"completed";
      const integrations=Object.fromEntries(all.rows.map(r=>[r.provider,{provider:providers[r.provider],status:r.status}]));
      await client.query(`
        update public.automation_leads
        set workflow_status=$2, integrations=integrations || $3::jsonb
        where workflow_id=$1
      `,[job.workflow_id,finalStatus,JSON.stringify(integrations)]);
    }
    await client.query("commit");
    return change.rowCount===1 ? status : "lease_lost";
  } catch (error) {
    await client.query("rollback").catch(()=>{});
    throw error;
  } finally {
    client.release();
  }
}

export async function drainOne(db, { take=claim, finish=settle, send=external }={}) {
  const job=await take(db);
  if(!job)return {status:"idle"};
  let result={ok:false};
  if(job.mode==="live"&&job.attempts<=maxAttempts&&Object.hasOwn(providers,job.provider)){
    const {name,email,phone,service,budget,timeline,message}=job;
    const lead={name,email,phone:phone||"",service,budget,timeline,message:message||""};
    const record={workflowId:job.workflow_id,createdAt:job.created_at,source:job.source,mode:job.mode,lead,qualification:score(lead),routing:job.routing};
    try{
      const response=await send(providers[job.provider],record,`heliogrid-${job.workflow_id}-${job.provider}`);
      if(deliveryStatuses.has(response?.status))result={ok:true,status:response.status};
    }catch(error){result={ok:false,retryable:error?.retryable!==false};}
  }
  return {status:await finish(db,job,result)};
}

function isAuthorized(req,secret) {
  if(!secret||typeof req.headers?.authorization!=="string"||!req.headers.authorization.startsWith("Bearer "))return false;
  const a=Buffer.from(req.headers.authorization.slice(7)),b=Buffer.from(secret);
  return a.length===b.length&&timingSafeEqual(a,b);
}

export function makeHandler({env=process.env,pool=getPool,drain=drainOne}={}) {
  return async function handler(req,res) {
    res.setHeader("Cache-Control","no-store");
    if(req.method!=="POST")return res.status(405).json({ok:false});
    if(!isAuthorized(req,env.CRON_SECRET))return res.status(401).json({ok:false});
    if(!integrationsAllowed(env)||env.OUTBOX_WORKER_ENABLED!=="true")return res.status(200).json({ok:true,status:"disabled"});
    try{return res.status(200).json({ok:true,...await drain(await pool())});}
    catch(error){console.error("Outbox worker unavailable",error?.code||"unavailable");return res.status(503).json({ok:false});}
  };
}
export default makeHandler();
