import test from "node:test";
import assert from "node:assert/strict";
import { makeHandler } from "../api/readiness.js";
import { poolOptions } from "../api/_lib/database.js";
import { ProviderResponseError, integrationsAllowed } from "../api/process-lead.js";
import { makeHandler as worker } from "../api/drain-outbox.js";

const token="fixture".repeat(7);
const header={authorization:"Bearer "+token};
const res=()=>({setHeader(){},status(n){this.code=n;return this;},json(body){this.body=body;return this;}});
test("readiness authenticates before querying and only returns explicit readiness fields",async()=>{
  let count=0;
  const route=makeHandler({env:{OPS_HEALTH_TOKEN:token},pool:async()=>{count++;return{};},inspect:async()=>({schemaReady:true,queue:{ready:0,oldestReadySeconds:0}})});
  const blocked=res();await route({method:"GET",headers:{}},blocked);
  assert.equal(blocked.code,401);assert.equal(count,0);
  const ok=res();await route({method:"GET",headers:header},ok);
  assert.equal(ok.code,200);assert.equal(ok.body.workerEnabled,false);assert.equal(count,1);
});
test("readiness fails for schema drift and flags stale active workers",async()=>{
  const env={OPS_HEALTH_TOKEN:token,DEMO_MODE:"false",ENABLE_REAL_INTEGRATIONS:"true",OUTBOX_WORKER_ENABLED:"true"};
  for(const [value,stale] of [[{schemaReady:false},false],[{schemaReady:true,queue:{oldestReadySeconds:1900}},true]]){
    const r=res();await makeHandler({env,pool:async()=>({}),inspect:async()=>value})({method:"GET",headers:header},r);
    assert.equal(r.code,503);assert.equal(Boolean(r.body.stale),stale);
  }
});
test("database TLS is fail-closed for non-loopback and URL cannot override TLS",()=>{
  const remote="postgres://fixture:fixture@example.com/a";
  assert.equal(poolOptions({DATABASE_URL:remote}).ssl.rejectUnauthorized,true);
  assert.throws(()=>poolOptions({DATABASE_URL:remote+"?sslmode=no-verify"}),/TLS/);
  assert.throws(()=>poolOptions({DATABASE_URL:remote,PGSSLMODE:"disable"}),/loopback/);
  assert.equal(poolOptions({DATABASE_URL:"postgres://fixture:fixture@localhost/a",PGSSLMODE:"disable"}).ssl,false);
});
test("permanent provider responses are not retried; activation is explicit",async()=>{
  assert.equal(new ProviderResponseError(403).retryable,false);
  assert.equal(new ProviderResponseError(429).retryable,true);
  assert.equal(new ProviderResponseError(503).retryable,true);
  const env={CRON_SECRET:token,DEMO_MODE:"false",ENABLE_REAL_INTEGRATIONS:"true"};
  assert.equal(integrationsAllowed(env),true);
  const r=res();await worker({env,pool:()=>{throw Error("should remain disabled");}})({method:"POST",headers:header},r);
  assert.equal(r.body.status,"disabled");
});
