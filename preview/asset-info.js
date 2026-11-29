const assetInfoTabs = {
  Dataflow: {'Power Query':'configuration','Connections':'connections','Destinations':'destinations','Refresh history':'runs'},
  DataPipeline: {'Run history':'runs'},
  Lakehouse: {'Storage':'storage'},
  Notebook: {'Notebook configuration':'configuration','Run history':'runs'},
  Report: {'Report pages':'pages'},
  SemanticModel: {'Model structure':'configuration','Refresh history':'refreshes'},
  Warehouse: {'Storage':'storage'}
}

function relatedCatalogAssets(asset) {
  return (liveCatalog?.assets || []).filter(item=>item.id!==asset.id &&
    ((item.workspaceId===asset.workspaceId && (item.parentId===asset.id || item.id===asset.parentId)) ||
      item.id===asset.modelId || item.modelId===asset.id))
}

function assetInfoFields(fields) {
  const available = fields.filter(([,value])=>value!=null && value!=='')
  if (!available.length) return '<p>Fabric did not return any fields for this section.</p>'
  return '<dl class="asset-info-fields">'+available.map(([label,value])=>
    '<div><dt>'+escapeHTML(label)+'</dt><dd>'+escapeHTML(value)+'</dd></div>').join('')+'</dl>'
}

function assetInfoTable(headers,rows,empty) {
  return rows.length ? dataTable(headers,rows.map(row=>row.map(value=>value ?? '—'))) :
    '<p>'+escapeHTML(empty)+'</p>'
}

function renderAssetOverview(body,asset) {
  const related = relatedCatalogAssets(asset)
  const fields = [['Workspace',asset.workspace],['Workspace ID',asset.workspaceId]]
  if (isDataset(asset)) {
    fields.push(['Source item',asset.parent],['Source item ID',asset.parentId],
      ['SQL object',assetName(asset)],['Columns',asset.columns?.length ?? asset.columnCount],
      ['Column source','Fabric SQL analytics endpoint'])
  } else {
    fields.push(['Item ID',asset.id],['Semantic model ID',asset.modelId])
  }
  if (['Lakehouse','Warehouse'].includes(asset.type)) {
    fields.push(['Indexed tables',related.filter(item=>item.type==='Table').length],
      ['Indexed views',related.filter(item=>item.type==='View').length],
      ['Indexed schemas',new Set(related.map(item=>item.schema).filter(Boolean)).size])
  }
  if (asset.type==='SemanticModel') fields.push(['Indexed reports',related.filter(item=>item.type==='Report').length])
  const sources = related.filter(item=>item.id===asset.parentId || item.id===asset.modelId)
  body.innerHTML='<article><h2>Overview</h2>'+(asset.description ? '<p>'+escapeHTML(asset.description)+'</p>' : '')+
    assetInfoFields(fields)+sources.map((item,index)=>'<button class="action" data-source-link="'+index+'">Open '+
      escapeHTML(assetName(item))+'</button>').join(' ')+'</article>'
  body.querySelectorAll('[data-source-link]').forEach(button=>{
    button.onclick=()=>showLiveAsset(sources[Number(button.dataset.sourceLink)])
  })
}

const utcDate = new Intl.DateTimeFormat('en-CA',{dateStyle:'medium',timeStyle:'short',timeZone:'UTC'})
function renderRunRows(runs) {
  function timestamp(value) {
    if (!value) return null
    const ms = Date.parse(/(?:Z|[+-]\d\d:\d\d)$/.test(value) ? value : value+'Z')
    return Number.isFinite(ms) ? ms : null
  }
  return assetInfoTable(['Status','Trigger','Started (UTC)','Ended (UTC)','Duration','Run ID'],runs.map(run=>{
    const start = timestamp(run.startTimeUtc || run.startTime)
    const end = timestamp(run.endTimeUtc || run.endTime)
    const seconds = start!=null && end!=null ? Math.max(0,Math.round((end-start)/1000)) : null
    return [run.status,run.invokeType || run.refreshType,start==null ? null : utcDate.format(start),
      end==null ? null : utcDate.format(end),seconds==null ? null : Math.floor(seconds/60)+'m '+seconds%60+'s',
      run.id || run.requestId]
  }), 'Fabric returned no recent runs for this item.')
}

function assetInfoContent(asset,section,info) {
  if (section==='runs' || section==='refreshes') return renderRunRows(info.runs)
  if (section==='pages') return assetInfoTable(['Page','Position'],[...info.pages].sort((a,b)=>a.order-b.order)
    .map(page=>[page.name,page.order==null ? null : page.order+1]),'Power BI returned no report pages.')
  if (section==='connections') return assetInfoTable(['Connection','Connectivity','Connector'],info.connections
    .map(row=>[row.name,row.type,row.connector]),'Fabric returned no connections.')
  if (section==='destinations') return '<p>Item-level output relationships from Fabric Relations (beta).</p>'+
    assetInfoTable(['Destination','Type'],info.destinations.map(row=>[row.name,assetType(row.type)]),
      'Fabric returned no item-level output relationships.')
  if (section==='storage') {
    const fields = {oneLakeTablesPath:'OneLake tables path',oneLakeFilesPath:'OneLake files path',
      defaultSchema:'Default schema',createdDate:'Created',collationType:'Collation',sqlStatus:'SQL endpoint status'}
    return assetInfoFields(Object.entries(fields).map(([key,label])=>[label,info.storage[key]]))
  }
  if (asset.type==='Dataflow') {
    const flag=value=>value==null ? null : value ? 'Yes' : 'No'
    return assetInfoFields([['Locale',info.locale],['Definition version',info.formatVersion],['Queries',info.queries.length]])+
      assetInfoTable(['Query','Load enabled','Hidden'],info.queries.map(query=>
        [query.name,flag(query.loadEnabled),flag(query.hidden)]),'Fabric returned no Power Query definitions.')
  }
  if (asset.type==='Notebook') {
    const names = info.attached.map(id=>(liveCatalog?.assets || []).find(item=>item.id===id)?.name || id)
    return assetInfoFields([['Language',info.language],['Code cells',info.codeCells],['Markdown cells',info.markdownCells],
      ['Default lakehouse',info.defaultLakehouse || info.defaultLakehouseId],
      ['Attached lakehouses',names.join(', ')],['Environment ID',info.environmentId]])
  }
  return assetInfoFields([['Compatibility level',info.compatibilityLevel],['Culture',info.culture],
    ['Default storage mode',info.defaultMode],['Relationships',info.relationshipCount],['Model tables',info.tables.length]])+
    assetInfoTable(['Table','Columns','Measures','Partition modes','Hidden'],info.tables.map(table=>
      [table.name,table.columns,table.measures.join(', ') || '—',table.modes.join(', ') || '—',table.hidden?'Yes':'No']),
    'Fabric returned no model tables.')
}

const pendingAssetInfo = new Map()
async function renderAssetInfo(body,asset,tab,section) {
  body.innerHTML='<article><h2>'+escapeHTML(tab)+'</h2><div data-info><p role="status">Loading metadata…</p></div></article>'
  const panel = body.querySelector('[data-info]')
  const query = new URLSearchParams({id:asset.id,section}).toString()
  let request = pendingAssetInfo.get(query)
  if (!request) {
    request = fetch('/api/catalog/asset/info?'+query).then(async response=>{
      if (!response.ok) throw Error('Metadata is unavailable for this item.')
      const info = await response.json()
      if (info.error) throw Error(info.error)
      return info
    }).finally(()=>pendingAssetInfo.delete(query))
    pendingAssetInfo.set(query,request)
  }
  try {
    const info = await request
    if (panel.isConnected) panel.innerHTML=assetInfoContent(asset,section,info)
  } catch (error) {
    if (!panel.isConnected) return
    panel.querySelector('[role=status]').textContent=error.message
    const retry = document.createElement('button')
    retry.className='action'
    retry.textContent='Retry'
    retry.onclick=()=>renderAssetInfo(body,asset,tab,section)
    panel.append(retry)
  }
}
