import test from "node:test";
import assert from "node:assert/strict";
import { createHandler } from "../api/process-lead.js";
import { drainOne, makeHandler } from "../api/drain-outbox.js";

const form={name:"Demo Only",email:"fixture@example.com",phone:"",service:"Apps",budget:"₹50k+",timeline:"ASAP",message:"Test plan"};
const mockRes=()=>({statusCode:200,setHeader(){},status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}});
const rateLimit=async()=>({allowed:true,remaining:9});
test("sandbox stores lead, explains score and enqueues nothing",async()=>{
  const env={DATABASE_URL:"synthetic",DEMO_MODE:"true",ENABLE_REAL_INTEGRATIONS:"true",HUBSPOT_ACCESS_TOKEN:"unused"};
  let stored;
  const handler=createHandler({env,rateLimit,save:async(...args)=>{stored=args;}});
  const res=mockRes();
  await handler({method:"POST",headers:{},body:form},res);
  assert.equal(res.statusCode,200);
  assert.deepEqual(stored[1],[]);
  assert.equal(res.body.integrations.hubspot.status,"disabled_in_sandbox");
  assert.equal(res.body.qualification.score,Object.values(res.body.qualification.factors).reduce((a,b)=>a+b,0));
});
test("live handler reports configured jobs queued only after persistence succeeds",async()=>{
  const env={DATABASE_URL:"synthetic",DEMO_MODE:"false",ENABLE_REAL_INTEGRATIONS:"true",SLACK_WEBHOOK_URL:"fake"};
  let res=mockRes();
  await createHandler({env,rateLimit,save:async(record,pending)=>{assert.deepEqual(pending,["slack"]);assert.equal(record.automation.status,"queued");}})({method:"POST",headers:{},body:form},res);
  assert.equal(res.body.integrations.slack.status,"queued");
  res=mockRes();
  await createHandler({env,rateLimit,save:async()=>{throw Error("Synthetic fault");}})({method:"POST",headers:{},body:form},res);
  assert.equal(res.statusCode,503);
  assert.equal(res.body.ok,false);
});
test("worker requires authorization and explicitly enabled live mode",async()=>{
  let touched=false;
  const handler=makeHandler({env:{CRON_SECRET:"fixture"},pool:async()=>{touched=true;}});
  const bad=mockRes();
  await handler({method:"POST",headers:{}},bad);
  assert.equal(bad.statusCode,401);
  const ok=mockRes();
  await handler({method:"POST",headers:{authorization:"Bearer fixture"}},ok);
  assert.deepEqual(ok.body,{ok:true,status:"disabled"});
  assert.equal(touched,false);
});
test("worker uses stable delivery key across attempts and never sends sandbox rows",async()=>{
  const keys=[];
  const send=async(provider,record,key)=>{keys.push(key);return {status:"sent"};};
  const finish=async(db,job,result)=>result.ok?"sent":"failed";
  for(const [mode,attempts] of [["live",1],["live",2],["sandbox",1],["live",5]]){
    const take=async()=>({...form,workflow_id:"fixture-id",provider:"webhook",mode,attempts});
    await drainOne({}, {take,send,finish});
  }
  assert.deepEqual(keys,["heliogrid-fixture-id-webhook","heliogrid-fixture-id-webhook"]);
});
