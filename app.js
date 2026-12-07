const $ = (id) => document.getElementById(id);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let latest = null;
const historyKey='heliogrid-leads-anonymous';
let history=[];
try {
  localStorage.removeItem('heliogrid-leads'); // Retire the old PII-bearing demo history.
  const saved=JSON.parse(localStorage.getItem(historyKey)||'[]');
  if(Array.isArray(saved))history=saved;
}catch{}

const style = document.createElement('style');
style.textContent = `
.live-panel{margin-top:18px;padding:18px;border:1px solid #dfe8f0;border-radius:18px;background:#fbfdff;color:#0d1c32}
.live-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:12px}
.live-stat{padding:12px;border-radius:12px;background:#f4f8fb;border:1px solid #e4edf4}
.live-stat strong{display:block;font-size:22px}.live-stat span{font-size:11px;color:#718096}
.history-row{display:flex;justify-content:space-between;gap:12px;padding:10px 0;border-bottom:1px solid #e5edf4;font-size:12px}
.history-row:last-child{border-bottom:0}.history-row small{color:#718096}.history-head{display:flex;align-items:center;justify-content:space-between;gap:12px}.history-clear{border:1px solid #dfe8f0;background:#fff;border-radius:9px;padding:7px 10px;color:#526177;font-size:11px;font-weight:700;cursor:pointer}.history-clear:hover{border-color:#94a9bc}
.status-running{color:#b7791f}.status-complete{color:#13804b}.status-failed{color:#c53030}
@media(max-width:700px){.live-grid{grid-template-columns:1fr}}
`;
document.head.appendChild(style);

function escapeHtml(value) {
  return String(value).replace(/[&<>'"]/g, (char) => ({'&':'&amp;','<':'&lt;','>':'&gt;',"'":'&#39;','"':'&quot;'}[char]));
}

function eventItem(title, description, state = 'complete') {
  const item = document.createElement('div');
  item.className = 'event';
  item.innerHTML = `<div class="dot">${state === 'failed' ? '!' : state === 'running' ? '…' : '✓'}</div><div><b>${escapeHtml(title)}</b><p>${escapeHtml(description)}</p></div><time class="status-${state}">${state}</time>`;
  $('timeline')?.appendChild(item);
}

function statusLabel(item) {
  if (!item) return 'unknown';
  if (item.status === 'disabled_in_sandbox') return 'disabled in sandbox';
  if (item.status === 'not_configured') return 'not configured';
  if (['sent','created','updated'].includes(item.status)) return 'live';
  return item.status;
}

function renderHistory() {
  let panel = $('live-panel');
  if (!panel) {
    panel = document.createElement('section');
    panel.id = 'live-panel';
    panel.className = 'live-panel';
    $('result')?.parentElement?.appendChild(panel);
  }
  const hot = history.filter((lead) => lead.tier === 'Hot').length;
  const avg = history.length ? Math.round(history.reduce((sum, lead) => sum + lead.score, 0) / history.length) : 0;
  panel.innerHTML = `<div class="history-head"><b>Local test history</b><button class="history-clear" type="button" id="clear-history" ${history.length ? "" : "disabled"}>Clear browser history</button></div><div class="live-grid"><div class="live-stat"><strong>${history.length}</strong><span>Leads processed in this browser</span></div><div class="live-stat"><strong>${hot}</strong><span>Hot leads</span></div><div class="live-stat"><strong>${avg || '—'}</strong><span>Average score</span></div></div><div style="margin-top:16px"><b>Recent activity</b>${history.slice(-5).reverse().map((lead) => `<div class="history-row"><span>Workflow ${escapeHtml(String(lead.workflowId).slice(0,8))}<br><small>${escapeHtml(lead.at)}</small></span><span>${lead.score}/100 · ${escapeHtml(lead.tier)}<br><small>${escapeHtml(lead.rep)}</small></span></div>`).join('') || '<p style="color:#718096;font-size:12px">No leads processed in this browser yet.</p>'}</div>`;
}

renderHistory();
$('live-panel')?.addEventListener('click', (event) => {
  if (event.target?.id !== 'clear-history') return;
  history = [];
  try{localStorage.removeItem(historyKey)}catch{}
  renderHistory();
});

$('sample')?.addEventListener('click', () => {
  $('name').value = 'Aarav Sharma';
  $('email').value = 'aarav@example.com';
  $('phone').value = '';
  $('service').value = 'Websites';
  $('budget').value = '₹25k–₹50k';
  $('timeline-select').value = 'Within 2 weeks';
  $('message').value = 'I need a conversion-focused website for my small business and want to start within the next two weeks. Please share the project scope and next steps.';
  $('website').value = '';
  $('name').focus();
});

$('form')?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('run');
  button.disabled = true;
  button.textContent = 'Saving test submission…';
  $('timeline').innerHTML = '';
  $('result').classList.remove('show');
  latest=null;
  if($('replay'))$('replay').hidden=true;

  const payload = { name: $('name').value.trim(), email: $('email').value.trim(), phone: $('phone')?.value.trim() || '', website: $('website')?.value.trim() || '', service: $('service').value, budget: $('budget').value, timeline: $('timeline-select').value, message: $('message').value.trim() };

  eventItem('Lead received', 'Lead captured and sent to the serverless sandbox workflow.', 'running');

  try {
    const response = await fetch('/api/process-lead', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || 'Automation request failed');

    await wait(250);
    const points=data.qualification.factors;
    const breakdown=points ? ` Budget +${points.budget}, timing +${points.timeline}, service +${points.service}, brief detail +${points.messageDetail}.` : '';
    eventItem('Rules-based qualification', `Score: ${data.qualification.score}/100.${breakdown}`);
    await wait(250);
    eventItem('Smart routing', `Classified as ${data.qualification.tier}; assigned to ${data.routing.representative}.`);

    const integrationEntries = [
      ['HubSpot CRM', data.integrations?.hubspot],
      ['Slack', data.integrations?.slack],
      ['Email', data.integrations?.email],
      ['Automation webhook', data.integrations?.webhook]
    ];

    for (const [label, integration] of integrationEntries) {
      await wait(220);
      eventItem(label, `Status: ${statusLabel(integration)}${integration?.error ? ` — ${integration.error}` : ''}`, integration?.status === 'failed' ? 'failed' : 'complete');
    }

    eventItem('Submission saved', `Automation status: ${data.automation.status} · Workflow ID: ${data.workflowId}`);

    $('tier').textContent = `${data.qualification.tier.toUpperCase()} LEAD`;
    $('score').textContent = `${data.qualification.score} / 100`;
    $('rep').textContent = data.routing.representative;
    $('mode').textContent = `${String(data.mode || 'sandbox').toUpperCase()} · ${data.automation.status}`;
    $('workflow-id').textContent = data.workflowId;
    $('result').classList.add('show');

    latest = data;
    if($('replay'))$('replay').hidden=!data.replayReceipt;
    history.push({
      score: data.qualification.score,
      tier: data.qualification.tier,
      rep: data.routing.representative,
      workflowId: data.workflowId,
      at: data.createdAt
    });
    history = history.slice(-25);
    try{localStorage.setItem(historyKey,JSON.stringify(history))}catch{}
    renderHistory();

    const book = $('book');
    if (data.followUp?.bookingUrl) {
      book.textContent = 'Open booking calendar ↗';
      book.disabled = false;
    } else {
      book.textContent = 'Booking URL not configured';
      book.disabled = true;
    }
    button.textContent = 'Run automation again ↻';
  } catch (error) {
    eventItem('Automation failed', error.message, 'failed');
    button.textContent = 'Retry automation →';
  } finally {
    button.disabled = false;
  }
});

$('book')?.addEventListener('click', () => {
  if (!latest?.followUp?.bookingUrl) return;
  window.open(latest.followUp.bookingUrl, '_blank', 'noopener,noreferrer');
  eventItem('Booking handoff', 'Opened the configured live booking calendar.');
  $('book').textContent = 'Booking calendar opened ✓';
});

const replay=document.createElement('button');
replay.id='replay';
replay.type='button';
replay.className='history-clear';
replay.textContent='Refresh redacted timeline';
replay.hidden=true;
$('book')?.after(replay);
replay.addEventListener('click',async()=>{
  const current=latest;
  if(!current?.replayReceipt)return;
  replay.disabled=true;
  try {
    const response=await fetch('/api/workflow-replay',{method:'POST',
      headers:{'Content-Type':'application/json',Authorization:'Bearer '+current.replayReceipt},
      body:JSON.stringify({workflowId:current.workflowId})});
    const data=await response.json();
    if(latest!==current)return;
    if(!response.ok||!data.ok)throw new Error(data.error||'Workflow replay unavailable.');
    $('timeline').replaceChildren();
    const q=data.qualification;
    eventItem('Saved qualification',`Score ${q.score}/100 · ${q.tier}. Budget +${q.factors.budget??'—'}, timing +${q.factors.timeline??'—'}, service +${q.factors.service??'—'}, brief detail +${q.factors.messageDetail??'—'}.`);
    for(const [provider,status] of Object.entries(data.integrations)){
      const state=status.status==='failed'?'failed':['queued','retry_scheduled'].includes(status.status)?'running':'complete';
      eventItem(provider,statusLabel(status),state);
    }
    eventItem('Stored workflow',`${data.automation.status} · ${data.createdAt}`);
    $('mode').textContent=`${data.mode.toUpperCase()} · ${data.automation.status}`;
  } catch(error) {if(latest===current)eventItem('Could not refresh timeline',error.message,'failed');}
  finally {replay.disabled=false;}
});
