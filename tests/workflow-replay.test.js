import test from "node:test";
import assert from "node:assert/strict";
import { receiptFor,isReceiptValid } from "../api/_lib/replay-receipt.js";
import { makeHandler } from "../api/workflow-replay.js";

const secret="test-secret-".repeat(4);
const workflowId="4bec3cfa-aaa8-4631-a2ce-b55361e126cb";
const other="8081be88-f201-4cb6-ac95-3c150fc2b981";
function res(){return {setHeader(){},status(code){this.code=code;return this;},json(body){this.body=body;return this;}}}
test("workflow receipt expires and is bound to one ID",()=>{
  const now=Date.now(),receipt=receiptFor(workflowId,secret,now);
  assert.equal(isReceiptValid(workflowId,receipt,secret,now),true);
  assert.equal(isReceiptValid(other,receipt,secret,now),false);
  assert.equal(isReceiptValid(workflowId,receipt,secret,now+16*60_000),false);
  assert.equal(receiptFor(workflowId,"short",now),null);
});
test("replay rejects mismatched workflow before querying and never returns contact identifiers",async()=>{
  let touched=0;
  const endpoint=makeHandler({env:{WORKFLOW_RECEIPT_SECRET:secret},read:async()=>{touched++;return {
    workflow_id:workflowId,mode:"sandbox",score:58,tier:"Warm",workflow_status:"sandbox_completed",
    qualification_factors:{budget:22,name:100},integrations:{slack:{status:"sent",message:"sensitive"}},
    name:"Private Person",email:"sensitive@example.com",phone:"0000000000",message:"private notes"
  };}});
  const headers={authorization:"Bearer "+receiptFor(workflowId,secret)};
  const bad=res();await endpoint({method:"POST",headers,body:{workflowId:other}},bad);
  assert.equal(bad.code,401);assert.equal(touched,0);
  const ok=res();await endpoint({method:"POST",headers,body:{workflowId}},ok);
  assert.equal(ok.code,200);assert.equal(touched,1);
  assert.deepEqual(ok.body.integrations.slack,{status:"sent"});
  assert.deepEqual(ok.body.qualification.factors,{budget:22});
  assert.doesNotMatch(JSON.stringify(ok.body),/Private Person|sensitive|0000000000|private notes/);
});
