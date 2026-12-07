import { createHash, randomUUID } from "node:crypto";
import { receiptFor } from "./_lib/replay-receipt.js";

export const RATE_LIMIT_MAX_REQUESTS = 10;
export const RATE_LIMIT_WINDOW_MINUTES = 15;
const services = ["AI Videos","Websites","Apps","UI/UX"];
const budgets = ["Under ₹10k","₹10k–₹25k","₹25k–₹50k","₹50k+"];
const timelines = ["Just exploring","Within 1 month","Within 2 weeks","ASAP"];
let poolPromise;
let rateLimitTablePromise;

export function integrationsAllowed(env = process.env) {
  return env.DEMO_MODE === "false" && env.ENABLE_REAL_INTEGRATIONS === "true";
}

function reply(res,status,data){
  res.setHeader("Content-Type","application/json; charset=utf-8");
  res.setHeader("Cache-Control","no-store");
  if(process.env.APP_ORIGIN){
    res.setHeader("Access-Control-Allow-Origin",process.env.APP_ORIGIN);
    res.setHeader("Vary","Origin");
  }
  res.setHeader("Access-Control-Allow-Methods","POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers","Content-Type, Idempotency-Key");
  return res.status(status).json(data);
}
const s=v=>typeof v==="string"?v.trim():"";
export function score(l){
  const b={"Under ₹10k":12,"₹10k–₹25k":22,"₹25k–₹50k":30,"₹50k+":36}[l.budget];
  const t={"Just exploring":8,"Within 1 month":18,"Within 2 weeks":25,"ASAP":30}[l.timeline];
  const sv={"AI Videos":18,"Websites":16,"Apps":16,"UI/UX":14}[l.service];
  const m=l.message.length>=60?12:l.message.length>=25?7:3;
  const n=Math.min(99,b+t+sv+m);
  return {score:n,tier:n>=72?"Hot":n>=52?"Warm":"Nurture",method:"rules_v1",factors:{budget:b,timeline:t,service:sv,messageDetail:m}};
}
async function request(url,opts={},timeout=7000){
  const c=new AbortController(),timer=setTimeout(()=>c.abort(),timeout);
  try{return await fetch(url,{...opts,signal:c.signal,redirect:"error"})}
  finally{clearTimeout(timer)}
}
export async function getPool(){
  if(!process.env.DATABASE_URL)throw Error("DATABASE_URL is not configured");
  if(!poolPromise){
    poolPromise=import("pg").then(({Pool})=>new Pool({
      connectionString:process.env.DATABASE_URL,
      ssl:process.env.PGSSLMODE==="disable"?false:{rejectUnauthorized:false},
      max:3,
      idleTimeoutMillis:10000,
      connectionTimeoutMillis:5000
    }));
  }
  return poolPromise;
}
export function clientIpHash(headers = {}) {
  const direct = s(headers["x-real-ip"]);
  const forwarded = s(headers["x-forwarded-for"]).split(",")[0].trim();
  const ip = direct || forwarded;
  return ip ? createHash("sha256").update(ip).digest("hex") : null;
}

async function enforceRateLimit(req) {
  const ipHash = clientIpHash(req.headers || {});
  if (!ipHash) throw new Error("Client IP is unavailable for rate limiting");
  const pool = await getPool();
  if (!rateLimitTablePromise) {
    rateLimitTablePromise = pool.query(`
      CREATE TABLE IF NOT EXISTS public.automation_rate_limits (
        ip_hash text PRIMARY KEY,
        window_started_at timestamptz NOT NULL DEFAULT now(),
        request_count integer NOT NULL DEFAULT 0 CHECK (request_count >= 0),
        updated_at timestamptz NOT NULL DEFAULT now()
      )
    `).catch((error) => {
      rateLimitTablePromise = null;
      throw error;
    });
  }
  await rateLimitTablePromise;
  const result = await pool.query(`
    INSERT INTO public.automation_rate_limits (ip_hash, window_started_at, request_count, updated_at)
    VALUES ($1, now(), 1, now())
    ON CONFLICT (ip_hash) DO UPDATE SET
      request_count = CASE
        WHEN automation_rate_limits.window_started_at <= now() - interval '15 minutes' THEN 1
        ELSE automation_rate_limits.request_count + 1
      END,
      window_started_at = CASE
        WHEN automation_rate_limits.window_started_at <= now() - interval '15 minutes' THEN now()
        ELSE automation_rate_limits.window_started_at
      END,
      updated_at = now()
    RETURNING request_count,
      GREATEST(1, CEIL(EXTRACT(EPOCH FROM (window_started_at + interval '15 minutes' - now())))::integer) AS retry_after_seconds
  `, [ipHash]);
  const row = result.rows[0];
  if (row.request_count % 100 === 0) {
    await pool.query("DELETE FROM public.automation_rate_limits WHERE updated_at < now() - interval '7 days'").catch(() => {});
  }
  return {
    allowed: row.request_count <= RATE_LIMIT_MAX_REQUESTS,
    remaining: Math.max(0, RATE_LIMIT_MAX_REQUESTS - row.request_count),
    retryAfterSeconds: Number(row.retry_after_seconds) || 60
  };
}

export const providers={hubspot:"HubSpot",slack:"Slack",email:"Email",webhook:"Webhook"};
export function configuredProviders(env=process.env) {
  return Object.keys(providers).filter(key => ({
    hubspot: env.HUBSPOT_ACCESS_TOKEN, slack: env.SLACK_WEBHOOK_URL,
    email: env.RESEND_API_KEY && env.LEAD_NOTIFY_EMAIL && env.LEAD_FROM_EMAIL,
    webhook: env.AUTOMATION_WEBHOOK_URL
  })[key]);
}

export async function persist(record, pending, pool) {
  const db=pool ?? await getPool(), l=record.lead;
  // One SQL statement: a failed enqueue rolls back the inserted lead.
  await db.query(
    `with inserted as (
      insert into public.automation_leads
        (workflow_id,source,mode,name,email,phone,service,budget,timeline,message,score,tier,routing,integrations,workflow_status,created_at,qualification_factors)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::jsonb,$15,$16,$18::jsonb)
      returning workflow_id
    )
    insert into public.automation_integration_outbox(workflow_id,provider)
      select inserted.workflow_id, pending.provider from inserted
      cross join unnest($17::text[]) as pending(provider)`,
    [record.workflowId,record.source,record.mode,l.name,l.email,l.phone||null,l.service,l.budget,l.timeline,l.message||null,
     record.qualification.score,record.qualification.tier,JSON.stringify(record.routing),JSON.stringify(record.integrations),record.automation.status,record.createdAt,pending,JSON.stringify(record.qualification.factors)]
  );
}

export async function external(name,record,deliveryKey){
  const l=record.lead;
  let url,headers={"Content-Type":"application/json"},body;
  if(name==="Webhook"){
    if(!process.env.AUTOMATION_WEBHOOK_URL)return {status:"not_configured"};
    url=new URL(process.env.AUTOMATION_WEBHOOK_URL);
    if(url.protocol!=="https:")throw Error("Webhook must use HTTPS");
    headers["Idempotency-Key"]=deliveryKey;
    body=JSON.stringify(record);
  }
  if(name==="Slack"){
    if(!process.env.SLACK_WEBHOOK_URL)return {status:"not_configured"};
    url=process.env.SLACK_WEBHOOK_URL;
    body=JSON.stringify({text:"DEMO lead: "+l.name+" · "+l.email+" · "+record.qualification.tier+" · "+l.service});
  }
  if(name==="Email"){
    if(!process.env.RESEND_API_KEY||!process.env.LEAD_NOTIFY_EMAIL||!process.env.LEAD_FROM_EMAIL)return {status:"not_configured"};
    url="https://api.resend.com/emails";
    headers.Authorization="Bearer "+process.env.RESEND_API_KEY;
    headers["Idempotency-Key"]=deliveryKey;
    body=JSON.stringify({from:process.env.LEAD_FROM_EMAIL,to:[process.env.LEAD_NOTIFY_EMAIL],subject:"[DEMO] "+record.qualification.tier+" lead "+record.workflowId,text:"Public demo submission\n"+JSON.stringify(l,null,2)+"\nScore: "+record.qualification.score+"\nWorkflow: "+record.workflowId});
  }
  if(name==="HubSpot"){
    const token=process.env.HUBSPOT_ACCESS_TOKEN;
    if(!token)return {status:"not_configured"};
    headers.Authorization="Bearer "+token;
    const parts=l.name.split(/\s+/);
    const search=await request("https://api.hubapi.com/crm/v3/objects/contacts/search",{method:"POST",headers,body:JSON.stringify({filterGroups:[{filters:[{propertyName:"email",operator:"EQ",value:l.email}]}],properties:["email"]})});
    if(!search.ok)throw Error("HubSpot search HTTP "+search.status);
    const found=(await search.json()).results?.[0];
    url=found?"https://api.hubapi.com/crm/v3/objects/contacts/"+encodeURIComponent(found.id):"https://api.hubapi.com/crm/v3/objects/contacts";
    body=JSON.stringify({properties:{email:l.email,firstname:parts.shift(),lastname:parts.join(" "),...(l.phone?{phone:l.phone}:{})}});
    const wr=await request(url,{method:found?"PATCH":"POST",headers,body});
    if(!wr.ok)throw Error("HubSpot write HTTP "+wr.status);
    return {status:found?"updated":"created"};
  }
  const resp=await request(url,{method:"POST",headers,body});
  if(!resp.ok)throw Error(name+" HTTP "+resp.status);
  return {status:"sent"};
}

export function createHandler({save=persist, rateLimit=enforceRateLimit, env=process.env}={}) {
 return async function handler(req,res){
  if(req.method==="OPTIONS")return reply(res,204,{});
  if(req.method!=="POST")return reply(res,405,{ok:false,error:"Method not allowed"});
  const origin=s(req.headers?.origin);
  if(origin&&process.env.APP_ORIGIN&&origin!==process.env.APP_ORIGIN){
    const host=s(req.headers?.["x-forwarded-host"]||req.headers?.host).split(",")[0];
    const protocol=s(req.headers?.["x-forwarded-proto"]).split(",")[0]||"https";
    if(!host||origin!==`${protocol}://${host}`)return reply(res,403,{ok:false,error:"Origin not allowed"});
  }
  const b=req.body&&typeof req.body==="object"&&!Array.isArray(req.body)?req.body:{};
  if(s(b.website))return reply(res,400,{ok:false,error:"Invalid submission."});
  const l={name:s(b.name),email:s(b.email).toLowerCase(),phone:s(b.phone),message:s(b.message),service:b.service,budget:b.budget,timeline:b.timeline};
  if(!l.name||l.name.length>100)return reply(res,400,{ok:false,error:"Name is required (maximum 100 characters)."});
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(l.email)||l.email.length>254)return reply(res,400,{ok:false,error:"Enter a valid email address."});
  if(l.phone.length>40||l.message.length>2000)return reply(res,400,{ok:false,error:"Phone or message exceeds the allowed length."});
  if(!services.includes(l.service)||!budgets.includes(l.budget)||!timelines.includes(l.timeline))return reply(res,400,{ok:false,error:"Choose a valid service, budget and timeline."});
  if(!env.DATABASE_URL)return reply(res,503,{ok:false,error:"Demo storage is not configured yet."});

  let limit;
  try { limit = await rateLimit(req); }
  catch (e) {
    console.error("Rate limiter unavailable", e);
    return reply(res,503,{ok:false,error:"Submission protection is temporarily unavailable. Please retry shortly."});
  }
  res.setHeader("X-RateLimit-Limit", String(RATE_LIMIT_MAX_REQUESTS));
  res.setHeader("X-RateLimit-Remaining", String(limit.remaining));
  if (!limit.allowed) {
    res.setHeader("Retry-After", String(limit.retryAfterSeconds));
    return reply(res,429,{ok:false,error:"Too many demo submissions from this network. Please wait before trying again."});
  }

  const demo=env.DEMO_MODE!=="false", enabled=integrationsAllowed(env);
  const pending=enabled ? configuredProviders(env) : [];
  const record={workflowId:randomUUID(),createdAt:new Date().toISOString(),source:"heliogrid_public_demo",mode:demo?"sandbox":"live",lead:l,qualification:score(l),routing:{representative:"MG Labs Co. — New Business",queue:"portfolio-leads"}};
  record.integrations=Object.fromEntries(Object.entries(providers).map(([key,provider])=>[key,{
    provider,status:pending.includes(key) ? "queued" : enabled ? "not_configured" : demo ? "disabled_in_sandbox" : "disabled"
  }]));
  record.automation={status:pending.length ? "queued" : demo ? "sandbox_completed" : "stored",configuredIntegrations:pending.length,successfulIntegrations:0};
  try{await save(record,pending)}
  catch(e){console.error("Lead persistence failed",e?.code||"unavailable");return reply(res,503,{ok:false,error:"Could not save this lead. No success was reported; please retry."})}
  return reply(res,200,{ok:true,mode:record.mode,workflowId:record.workflowId,createdAt:record.createdAt,lead:l,qualification:record.qualification,routing:record.routing,integrations:record.integrations,automation:record.automation,replayReceipt:receiptFor(record.workflowId,env.WORKFLOW_RECEIPT_SECRET),followUp:{bookingReady:Boolean(env.BOOKING_URL),bookingUrl:env.BOOKING_URL||null}});
 };
}
export default createHandler();
