import test from "node:test";
import assert from "node:assert/strict";
import { createHandler, persist } from "../api/process-lead.js";
import { claim, drainOne } from "../api/drain-outbox.js";
import { databaseStatus } from "../api/readiness.js";
import { ProviderResponseError } from "../api/process-lead.js";

const url=process.env.HELIO_TEST_DATABASE_URL;
const form={name:"CI fixture",email:"example@example.com",phone:"",service:"Websites",budget:"₹10k–₹25k",timeline:"Within 1 month",message:"Synthetic staging submission."};
const response=()=>({setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}});
test("PostgreSQL sandbox submission, durable live queue, contention and retry", {skip:!url},async()=>{
  const { Pool }=await import("pg");
  const db=new Pool({connectionString:url});
  try{
    assert.deepEqual(await databaseStatus(db),{schemaReady:true,queue:{ready:0,expiredLeases:0,failed:0,oldestReadySeconds:0}});
    const submit=async (env) => {
      const r=response();
      await createHandler({env:{DATABASE_URL:url,...env},rateLimit:async()=>({allowed:true}),save:(record,pending)=>persist(record,pending,db)})({method:"POST",headers:{},body:form},r);
      assert.equal(r.code,200);
      return r.body.workflowId;
    };
    const sandboxId=await submit({DEMO_MODE:"true",ENABLE_REAL_INTEGRATIONS:"true",SLACK_WEBHOOK_URL:"not-called"});
    assert.equal((await db.query("select count(*)::int as n from public.automation_leads where workflow_id=$1",[sandboxId])).rows[0].n,1);
    assert.equal((await db.query("select count(*)::int as n from public.automation_integration_outbox where workflow_id=$1",[sandboxId])).rows[0].n,0);

    const stored=await db.query("select qualification_factors from public.automation_leads where workflow_id=$1",[sandboxId]);
    assert.equal(stored.rows[0].qualification_factors.service,16);
    const liveId=await submit({DEMO_MODE:"false",ENABLE_REAL_INTEGRATIONS:"true",AUTOMATION_WEBHOOK_URL:"not-called"});
    assert.equal((await databaseStatus(db)).queue.ready,1);
    const contenders=await Promise.all([claim(db),claim(db)]);
    const taken=contenders.filter(Boolean);
    assert.equal(taken.length,1);
    assert.equal(taken[0].workflow_id,liveId);
    const errored=await drainOne(db,{take:async()=>taken[0],send:async()=>{throw Error("fake provider down");}});
    assert.equal(errored.status,"retry_scheduled");
    assert.equal((await drainOne(db)).status,"idle");
    await db.query("update public.automation_integration_outbox set available_at=now() where workflow_id=$1",[liveId]);
    const retried=await drainOne(db,{send:async(provider,record,key)=>{
      assert.equal(provider,"Webhook");
      assert.equal(key,`heliogrid-${liveId}-webhook`);
      return {status:"sent"};
    }});
    assert.equal(retried.status,"sent");
    assert.equal((await db.query("select workflow_status from public.automation_leads where workflow_id=$1",[liveId])).rows[0].workflow_status,"completed");
    await submit({DEMO_MODE:"false",ENABLE_REAL_INTEGRATIONS:"true",AUTOMATION_WEBHOOK_URL:"not-called"});
    const terminal=await drainOne(db,{send:async()=>{throw new ProviderResponseError(403);}});
    assert.equal(terminal.status,"failed");
    assert.equal((await databaseStatus(db)).queue.failed,1);
  }finally{await db.end();}
});
