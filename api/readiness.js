import { timingSafeEqual } from "node:crypto";
import { getPool } from "./_lib/database.js";
import { integrationsAllowed } from "./process-lead.js";

function authorized(req, token) {
  if(typeof token!=="string"||token.length<32||typeof req.headers?.authorization!=="string")return false;
  const a=Buffer.from(req.headers.authorization), b=Buffer.from("Bearer "+token);
  return a.length===b.length&&timingSafeEqual(a,b);
}

export async function databaseStatus(pool) {
  const shape=(await pool.query(`
    select to_regclass('public.automation_leads') is not null
      and to_regclass('public.automation_integration_outbox') is not null
      and to_regclass('public.automation_rate_limits') is not null
      and exists (select 1 from information_schema.columns where table_schema='public'
      and table_name='automation_leads' and column_name='qualification_factors') as schema_ready
  `)).rows[0];
  if(!shape?.schema_ready)return {schemaReady:false};
  const state=(await pool.query(`
    select count(*) filter(where state='pending' and available_at<=now())::int as pending_ready,
      count(*) filter(where state='running' and lease_until<=now())::int as expired_leases,
      count(*) filter(where state='failed')::int as terminal_failures,
      greatest(0,coalesce(extract(epoch from (now()-min(available_at)
        filter(where state='pending' and available_at<=now())))::int,0)) as oldest_ready_seconds
    from public.automation_integration_outbox
  `)).rows[0];
  return {schemaReady:true,queue:{
    ready:state.pending_ready,expiredLeases:state.expired_leases,
    failed:state.terminal_failures,oldestReadySeconds:state.oldest_ready_seconds
  }};
}
export function makeHandler({env=process.env,pool=getPool,inspect=databaseStatus}={}) {
  return async (req,res)=>{
    res.setHeader("Cache-Control","no-store");
    if(req.method!=="GET")return res.status(405).json({ok:false});
    if(!authorized(req,env.OPS_HEALTH_TOKEN))return res.status(401).json({ok:false});
    try{
      const data=await inspect(await pool());
      const workerEnabled=integrationsAllowed(env)&&env.OUTBOX_WORKER_ENABLED==="true";
      const stale=workerEnabled&&data.queue?.oldestReadySeconds>1800;
      const ok=data.schemaReady&&!stale;
      return res.status(ok?200:503).json({ok,workerEnabled,stale,...data});
    }catch{
      return res.status(503).json({ok:false,schemaReady:false});
    }
  };
}
export default makeHandler();
