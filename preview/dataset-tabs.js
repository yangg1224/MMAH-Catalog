const datasetTabs = ['Columns', 'Sample Data', 'Queries', 'Data Observability', 'Lineage', 'Contract', 'Custom Properties']
const assetStorage = 'fabric-catalog-asset-metadata-v1'
const governanceKeys = ['Domains', 'Owners', 'Tier', 'Certification', 'Retention period']
const isDataset = asset => ['Table','View'].includes(asset.type)
const liveReads = new Map()

function readNotes(asset) {
  try { return JSON.parse(localStorage.getItem(assetStorage+asset.id)) || {} }
  catch { return {} }
}

function governanceFields(asset) {
  const notes=readNotes(asset)
  return governanceKeys.map(label=>'<div><dt>'+label+'</dt><dd>'+escapeHTML(notes.governance?.[label] || '—')+'</dd></div>').join('')
}

function dataTable(fields,rows) {
  const cell = value => value===null ? '<i>NULL</i>' : escapeHTML(value)
  return '<div class="catalog-table-scroll"><table class="data-grid"><thead><tr>'+
    fields.map(name=>'<th scope="col">'+escapeHTML(name)+'</th>').join('')+'</tr></thead><tbody>'+
    rows.map(row=>'<tr>'+row.map(value=>'<td>'+cell(value)+'</td>').join('')+'</tr>').join('')+
    '</tbody></table></div>'
}

async function loadDatasetRead(asset,mode) {
  const key=JSON.stringify([asset.id,mode])
  if (liveReads.get(key)?.pending) return
  liveReads.set(key,{pending:true})
  updateAssetBody()
  try {
    const response=await fetch('/api/catalog/asset/'+mode+'?'+new URLSearchParams({id:asset.id}),{method:'POST'})
    if (!response.ok) throw Error()
    liveReads.set(key,await response.json())
  } catch {
    liveReads.set(key,{error:'The SQL metadata service is unavailable.'})
  }
  if (active==='Live Asset' && detailedAsset.id===asset.id) updateAssetBody()
}

function readPanel(body,asset,mode,label,description,content) {
  const current=liveReads.get(JSON.stringify([asset.id,mode]))
  body.innerHTML=`<article><div class="section-head"><div><h2>${label}</h2><p>${description}</p></div>
    <button class="action" data-load ${current?.pending?'disabled':''}>${current?.pending?'Loading…':current?'Reload from Fabric':'Load from Fabric'}</button></div>
    ${current?.error?'<p role="status">'+escapeHTML(current.error)+'</p>':current&&!current.pending?content(current):''}</article>`
  body.querySelector('[data-load]').onclick=()=>loadDatasetRead(asset,mode)
}

function renderDatasetTab(body,asset) {
  const notes=readNotes(asset)
  switch(detailTab) {
    case 'Sample Data':
      readPanel(body,asset,'sample','Sample Data','Up to 10 rows and 20 columns from the SQL endpoint.',data=>
        data.rows.length?dataTable(data.fields,data.rows):'<p>No rows returned.</p>')
      break
    case 'Queries':
      readPanel(body,asset,'queries','Queries','Recent Query Insights requests containing the table name. Results may include unrelated text matches.',data=>
        data.rows.length?dataTable(data.fields,data.rows):'<p>No matching requests returned.</p>')
      break
    case 'Data Observability':
      readPanel(body,asset,'profile','Data Observability','Null and distinct counts from up to 100 rows and 20 columns.',data=>
        '<p>Rows profiled: <strong>'+data.count+'</strong></p>'+dataTable(['Column','Nulls','Distinct non-null values'],
          data.columns.map(column=>[column.name,column.nulls,column.distinct])))
      break
    case 'Contract':
      renderContract(body,asset,notes)
      break
    case 'Custom Properties':
      renderProperties(body,notes)
      break
  }
}

function renderProperties(body,notes) {
  const properties=notes.properties || []
  body.innerHTML=`<article><h2>Custom Properties</h2>
    <small>Previously saved in this browser</small>
    ${properties.length?dataTable(['Property','Value'],properties.map(item=>[item.name,item.value])):'<p>No custom properties yet.</p>'}</article>`
}

function renderContract(body,asset,notes) {
  const rule=notes.contract
  const profile=liveReads.get(JSON.stringify([asset.id,'profile']))
  const result=profile?.columns?.find(column=>column.name===rule?.column)
  body.innerHTML=`<article><h2>Contract</h2>
    <small>Local rule · Evaluated against a bounded Fabric sample</small>
    ${rule?`<p><strong>${escapeHTML(rule.column)}</strong> must have no null values.</p>
      <button class="action" data-check ${profile?.pending?'disabled':''}>${profile?.pending?'Checking…':'Check sample'}</button>
      ${result&&profile.count?`<p role="status">${result.nulls===0?'Passed':'Failed'} · ${result.nulls} nulls in ${profile.count} sampled rows.</p>`:profile?.pending?'':profile?`<p role="status">${escapeHTML(profile.error || 'No sampled rows for this column.')}</p>`:''}`:'<p>No contract defined.</p>'}</article>`
  const check=body.querySelector('[data-check]')
  if (check) check.onclick=()=>loadDatasetRead(asset,'profile')
}
