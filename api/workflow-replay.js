import { isReceiptValid } from "./_lib/replay-receipt.js";
import { getPool, providers } from "./process-lead.js";

const outcome = new Set(["queued","retry_scheduled","disabled","disabled_in_sandbox","not_configured","sent","created","updated","failed"]);
export function replayPayload(row) {
  const factors=Object.fromEntries(["budget","timeline","service","messageDetail"]
    .filter(k=>Number.isInteger(row.qualification_factors?.[k])).map(k=>[k,row.qualification_factors[k]]));
  const integrations=Object.fromEntries(Object.keys(providers).map(k=>{
    const status=row.integrations?.[k]?.status;
    return [k,{status:outcome.has(status)?status:"unknown"}];
  }));
  return {
    workflowId:row.workflow_id,createdAt:row.created_at,mode:row.mode,
    qualification:{score:row.score,tier:row.tier,factors},integrations,automation:{status:row.workflow_status}
  };
}
export async function readReplay(id) {
  const pool=await getPool();
  const r=await pool.query(`select workflow_id,created_at,mode,score,tier,qualification_factors,integrations,workflow_status
    from public.automation_leads where workflow_id=$1`,[id]);
  return r.rows[0];
}
export function makeHandler({env=process.env,read=readReplay}={}) {
  return async (req,res)=>{
    res.setHeader("Cache-Control","no-store");
    if(req.method!=="POST")return res.status(405).json({ok:false});
    const id=req.body?.workflowId, auth=req.headers?.authorization;
    if(typeof auth!=="string"||!auth.startsWith("Bearer ")||!isReceiptValid(id,auth.slice(7),env.WORKFLOW_RECEIPT_SECRET)){
      return res.status(401).json({ok:false,error:"Workflow receipt expired or invalid."});
    }
    try {
      const row=await read(id);
      return row?res.status(200).json({ok:true,...replayPayload(row)}):res.status(404).json({ok:false,error:"Workflow unavailable."});
    } catch {
      return res.status(503).json({ok:false,error:"Replay temporarily unavailable."});
    }
  };
}
export default makeHandler();
