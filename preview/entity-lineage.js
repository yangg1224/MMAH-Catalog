function lineageSelect(label, name, values, current) {
  return `<label>${escapeHTML(label)}<select aria-label="${escapeHTML(label)}" data-lineage="${name}">${values.map(value=>{
    const [key,text] = Array.isArray(value)?value:[value,value]
    return `<option value="${escapeHTML(key)}" ${String(current)===String(key)?'selected':''}>${escapeHTML(text)}</option>`
  }).join('')}</select></label>`
}

function lineageDateControls(options) {
  return `${lineageSelect('Evidence date','time',['All time',['7','Last 7 days'],['14','Last 14 days'],['28','Last 28 days'],'Custom range','Point in time'],options.time)}
    ${options.time==='Custom range'?`<label>Start date<input type="date" data-lineage="from" value="${options.from}"></label>`:''}
    ${['Custom range','Point in time'].includes(options.time)?`<label>${options.time==='Point in time'?'As of':'End date'}<input type="date" data-lineage="to" value="${options.to}"></label>`:''}`
}

function lineageEvidence(relation, graph) {
  const from = graph.byId.get(relation.from), to = graph.byId.get(relation.to)
  return `<details class="lineage-relation"><summary>${escapeHTML(assetName(from))} → ${escapeHTML(assetName(to))}</summary>
    <ul>${relation.evidence.map(edge=>`<li>${escapeHTML(edge.label)}${edge.stale?' (last successful scan)':''}
      ${edge.activity?' · '+escapeHTML(edge.activity):''}${edge.runId?' · Run '+escapeHTML(edge.runId):''}
      ${edge.observedAt?' · '+escapeHTML(new Date(edge.observedAt).toLocaleString()):''}
      ${edge.retiredAt?' · Last recorded before '+escapeHTML(new Date(edge.retiredAt).toLocaleDateString()):''}
      ${edge.description?`<p>${escapeHTML(edge.description)}</p>`:''}</li>`).join('')}</ul>
    ${relation.columns.length?dataTable(['Source column','Target column'],relation.columns.map(pair=>[pair.from,pair.to])):''}
    ${relation.evidence.some(edge=>edge.manual)?'<button class="action" data-edit-edge>Edit manual relationship</button>':''}
    </details>`
}

function openLineageAsset(asset) {
  if (asset.members) {
    panel.innerHTML = `<h2>${escapeHTML(asset.name)}</h2><ul>${asset.members.map((item,index)=>
      `<li><button class="asset-link" data-group-member="${index}">${escapeHTML(assetName(item))}</button></li>`).join('')}</ul><form method="dialog"><button>Close</button></form>`
    panel.querySelectorAll('[data-group-member]').forEach(button=>button.onclick=()=>{
      panel.close()
      showLiveAsset(asset.members[Number(button.dataset.groupMember)],'Lineage')
    })
    panel.showModal()
    return
  }
  const properties = [
    ['Type',assetType(asset.type)],
    ['Owner',asset.registration?.record?.owner || readNotes(asset).governance?.Owners],
    ['Tier',readNotes(asset).governance?.Tier || asset.tier],
    ['Domain',lineageGroupFields.Domain(asset)],
    ['Tags',asset.tags?.map(value=>value.name || value).join(', ')],
    ['Registration',asset.registration?.status]
  ].filter(([,value])=>value)
  panel.innerHTML = `<h2>${escapeHTML(assetName(asset))}</h2><p>${escapeHTML(assetLocation(asset))}</p>
    ${asset.description?`<p>${escapeHTML(asset.description)}</p>`:''}
    <dl class="lineage-asset-properties">${properties.map(([label,value])=>
      `<div><dt>${escapeHTML(label)}</dt><dd>${escapeHTML(value)}</dd></div>`).join('')}</dl>
    ${asset.columnCount||asset.columns?.length?'<details data-lineage-schema><summary>Columns</summary><div role="status">Loading columns…</div></details>':''}
    <button class="action" data-open-asset>Open asset details</button>
    <button class="action" data-focus-asset>Explore its lineage</button>
    <form method="dialog"><button>Close</button></form>`
  panel.querySelector('[data-open-asset]').onclick=()=>{panel.close();showLiveAsset(asset)}
  panel.querySelector('[data-focus-asset]').onclick=()=>{panel.close();showLiveAsset(asset,'Lineage')}
  const schema = panel.querySelector('[data-lineage-schema]')
  schema?.addEventListener('toggle',async()=>{
    const body = schema.querySelector('div')
    try {
      const response = await fetch('/api/catalog/asset?'+new URLSearchParams({id:asset.id}))
      if (!response.ok) throw Error()
      const result = await response.json()
      body.innerHTML = dataTable(['Name','Data type'],(result.columns || []).map(column=>[column.name,column.dataType || '']))
    } catch {
      body.textContent='Column details are unavailable.'
    }
  },{once:true})
  panel.showModal()
}

function impactRows(graph, options) {
  const reach = options.direction==='Upstream' ? graph.upstream : graph.downstream
  if (options.level==='Column') {
    const root = graph.levels.keys().next().value
    const traced = options.column ? columnTrace(graph,root,options.column,options.direction) : null
    return [...reach.edges].flatMap(edge=>edge.columns.filter(pair=>!traced || traced.has(pair)).map(pair=>{
      const source = graph.byId.get(edge.from), target = graph.byId.get(edge.to)
      const asset = options.direction==='Upstream'?source:target
      return {asset, depth:reach.distance.get(asset.id), source:assetName(source), sourceColumn:pair.from,
        target:assetName(target), targetColumn:pair.to}
    })).filter(row=>row.depth>0)
  }
  return [...reach.distance].filter(([,depth])=>depth>0).map(([id,depth])=>({asset:graph.byId.get(id),depth}))
}

const impactFields = {
  type:['Asset type',row=>assetType(row.asset.type)],
  workspace:['Workspace',row=>row.asset.workspace],
  parent:['Lakehouse / Warehouse',row=>row.asset.parent],
  schema:['Schema',row=>row.asset.schema],
  depth:['Hops',row=>row.depth],
  description:['Description',row=>row.asset.description],
  owners:['Owner',row=>row.asset.registration?.record?.owner || readNotes(row.asset).governance?.Owners],
  domain:['Domain',row=>lineageGroupFields.Domain(row.asset)],
  product:['Data product',row=>lineageGroupFields['Data product'](row.asset)],
  tier:['Tier',row=>readNotes(row.asset).governance?.Tier || row.asset.tier],
  tag:['Tag',row=>row.asset.tags?.map(value=>value.name || value).join(', ')],
  glossary:['Glossary term',row=>row.asset.glossaryTerms?.map(value=>value.name || value).join(', ')]
}

function bindImpact(container, graph, options) {
  const rows = impactRows(graph,options)
  const fields = Object.entries(impactFields)
  const facets = fields.filter(([key])=>!['depth','description'].includes(key))
    .map(([key,[label,get]])=>[key,label,[...new Set(rows.map(get).filter(Boolean))].sort()])
    .filter(([, ,values])=>values.length)
  container.innerHTML = `<div class="lineage-controls"><label>Search results <input type="search" data-impact-search></label>
    ${facets.map(([key,label,values])=>lineageSelect(label,key,[['','All'],...values],options.filters?.[key] || '')).join('')}
    ${lineageSelect('Sort by','sort',[['depth','Nearest first'],['name','Asset name A–Z']],options.sort || 'depth')}
    <details><summary>Customize columns</summary>${fields.map(([key,[label]])=>
      `<label><input type="checkbox" data-impact-field="${key}" ${(options.fields || ['type','workspace','depth']).includes(key)?'checked':''}> ${label}</label>`).join('')}</details>
    <button class="action" data-impact-export>Export CSV</button>
    </div><p aria-live="polite" data-impact-count></p><div data-impact-table></div><div data-impact-pages class="lineage-controls"></div>`
  const search = container.querySelector('[data-impact-search]')
  search.value = options.search || ''
  let visible = [], headers = [], values = [], page = 0
  function draw() {
    options.search = search.value
    options.sort = container.querySelector('[data-lineage=sort]').value
    options.filters = Object.fromEntries([...container.querySelectorAll('select:not([data-lineage=sort])')].map(select=>[select.dataset.lineage,select.value]))
    options.fields = [...container.querySelectorAll('[data-impact-field]:checked')].map(input=>input.dataset.impactField)
    const query = search.value.trim().toLowerCase()
    visible = rows.filter(row=>[assetName(row.asset),row.sourceColumn,row.targetColumn].some(value=>value?.toLowerCase().includes(query)) &&
      Object.entries(options.filters).every(([key,value])=>!value || impactFields[key][1](row)===value))
      .sort((a,b)=>(options.sort==='depth'?a.depth-b.depth:0) || assetName(a.asset).localeCompare(assetName(b.asset)))
    const getters = fields.filter(([key])=>options.fields.includes(key)).map(([,pair])=>pair)
    const columns = options.level==='Column'
    headers = [...(columns?['Source','Source column','Target','Target column']:['Asset']),...getters.map(([label])=>label)]
    values = visible.map(row=>[...(columns?[row.source,row.sourceColumn,row.target,row.targetColumn]:[assetName(row.asset)]),
      ...getters.map(([,get])=>get(row) ?? '')])
    container.querySelector('[data-impact-count]').textContent = visible.length+' results'
    const start = page*25
    const table = container.querySelector('[data-impact-table]')
    table.innerHTML = values.length ? dataTable(headers,values.slice(start,start+25)) : '<p>No matching dependencies in this view.</p>'
    table.querySelectorAll('tbody tr').forEach((tr,index)=>{
      const cell = tr.cells[options.level==='Column' && options.direction==='Downstream'?2:0]
      const button = document.createElement('button')
      button.className='asset-link'
      button.textContent=cell.textContent
      button.onclick=()=>openLineageAsset(visible[start+index].asset)
      cell.replaceChildren(button)
    })
    const paging = container.querySelector('[data-impact-pages]')
    const pages = Math.ceil(visible.length/25)
    paging.innerHTML = pages>1 ? `<button class="action" data-prev ${!page?'disabled':''}>Previous rows</button>
      <span>Page ${page+1} of ${pages}</span><button class="action" data-next ${page>=pages-1?'disabled':''}>Next rows</button>`:''
    if (pages>1) {
      paging.querySelector('[data-prev]').onclick=()=>{page--;draw()}
      paging.querySelector('[data-next]').onclick=()=>{page++;draw()}
    }
    container.querySelector('[data-impact-export]').disabled = !values.length
  }
  container.addEventListener('input',()=>{page=0;draw()})
  container.querySelector('[data-impact-export]').onclick=()=>{
    const csv = [headers,...values].map(row=>row.map(value=>{
      const raw = String(value)
      return '"'+(/^\s*[=+@-]|^[\t\r\n]/.test(raw)?"'":'')+raw.replaceAll('"','""')+'"'
    }).join(',')).join('\r\n')
    const link = document.createElement('a')
    link.href=URL.createObjectURL(new Blob([csv],{type:'text/csv;charset=utf-8'}))
    link.download='lineage-impact.csv'
    link.click()
    setTimeout(()=>URL.revokeObjectURL(link.href),1000)
  }
  draw()
}

async function lineagePost(path,payload) {
  const response = await fetch('/api/catalog/lineage/'+path,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(payload)
  })
  if (!response.ok) throw Error('The catalog could not save the change.')
  const result = await response.json()
  if (result.error) throw Error(result.error)
  return result
}

function editLineage(root, inventory, relation, refresh) {
  const old = relation?.evidence.find(edge=>edge.manual)
  const choices = [...inventory].sort((a,b)=>assetName(a).localeCompare(assetName(b))).map(asset=>
    [asset.id,assetName(asset)+' ('+assetLocation(asset)+')'])
  const select = (label,key,values,value)=>lineageSelect(label,key,[['','Choose an asset'],...values],value)
  panel.innerHTML = `<form class="lineage-editor"><h2>${old?'Edit':'Add'} lineage</h2>
    ${select('Source asset','source',choices,old?.from || root.id)}
    ${select('Target asset','target',choices,old?.to || '')}
    <label>Description <textarea aria-label="Description" name="description" maxlength="1000" rows="2">${escapeHTML(old?.description || '')}</textarea></label>
    <div data-mappings></div>
    <button type="button" data-add-mapping class="action" disabled>Add column mapping</button>
    <p role="status" data-editor-status></p>
    <button type="submit" data-save>Save relationship</button>
    ${old?'<button type="button" data-remove>Remove manual relationship</button>':''}
    <button type="button" data-cancel>Cancel</button></form>`
  const form = panel.querySelector('form')
  const source = form.querySelector('[data-lineage=source]'), target = form.querySelector('[data-lineage=target]')
  const mappings = form.querySelector('[data-mappings]'), add = form.querySelector('[data-add-mapping]')
  const save = form.querySelector('[data-save]'), remove = form.querySelector('[data-remove]')
  const status = form.querySelector('[data-editor-status]')
  const columnCache = new Map()
  let fields = [[],[]], request = 0
  if (old) source.disabled = target.disabled = true
  form.querySelector('[data-cancel]').onclick=()=>panel.close()

  function addMapping(pair={}) {
    const row = document.createElement('div')
    row.className = 'lineage-mapping'
    row.innerHTML = fields.map((values,index)=>lineageSelect(index?'Target column':'Source column',
      index?'targetColumn':'sourceColumn',[['','Choose a column'],...values],index?pair.to:pair.from)).join('')+
      '<button type="button" class="action" data-remove-mapping>Remove</button>'
    row.querySelector('button').onclick=()=>row.remove()
    mappings.append(row)
  }
  async function columns(id) {
    if (!id) return []
    const activeEdges = liveCatalog?.lineageEdges || []
    const known = activeEdges.filter(edge=>edge.to===id && edge.label==='Direct Lake · model definition')
      .flatMap(edge=>(edge.columns || []).map(pair=>pair.to))
    if (!columnCache.has(id)) {
      columnCache.set(id,fetch('/api/catalog/asset?'+new URLSearchParams({id})).then(async response=>{
        if (!response.ok) throw Error()
        const data = await response.json()
        return [...new Set([...(data.columns || []).map(column=>column.name),...known])]
      }).catch(()=>known))
    }
    return columnCache.get(id)
  }
  async function loadFields(pairs=[]) {
    const current = ++request
    mappings.replaceChildren()
    add.disabled = true
    save.disabled = !source.value || !target.value || source.value===target.value || pairs.length>0
    const available = await Promise.all([columns(source.value),columns(target.value)])
    if (current!==request) return
    fields = available
    add.disabled = fields.some(values=>!values.length)
    if (pairs.length && add.disabled) {
      status.textContent = 'The saved column mappings could not be loaded. Try refreshing the catalog.'
      return
    }
    pairs.forEach(addMapping)
    save.disabled = !source.value || !target.value || source.value===target.value
  }
  source.onchange = target.onchange = ()=>loadFields()
  add.onclick=()=>addMapping()
  async function submit(removeEntry=false) {
    const pairs = [...mappings.children].map(row=>{
      const [from,to] = [...row.querySelectorAll('select')].map(control=>control.value)
      return {from,to}
    })
    if (!removeEntry && pairs.some(pair=>!pair.from || !pair.to)) {
      status.textContent='Choose both columns in each mapping.'
      return
    }
    save.disabled = true
    if (remove) remove.disabled = true
    try {
      await lineagePost('entries',{from:source.value,to:target.value,description:form.elements.description.value,
        columns:pairs,remove:removeEntry})
      await loadLineageEntries()
      panel.close()
      refresh()
    } catch (error) {
      status.textContent=error.message
      save.disabled = false
      if (remove) remove.disabled = false
    }
  }
  form.onsubmit=event=>{event.preventDefault();submit()}
  if (remove) remove.onclick=()=>submit(true)
  loadFields(old?.columns)
  panel.showModal()
}

function bindLineageView(host, asset, inventory, options) {
  let dispose
  function draw(focus, changedLayer) {
    const scroll = host.querySelector('.lineage-layers')?.scrollLeft
    dispose?.()
    const graph = connectedLineage(asset,inventory,options)
    const fields = [...new Set(graph.relations.flatMap(edge=>edge.from===asset.id?edge.columns.map(pair=>pair.from):
      edge.to===asset.id?edge.columns.map(pair=>pair.to):[]))].sort()
    if (!fields.includes(options.column)) options.column=''
    const groups = Object.entries(lineageGroupFields).filter(([,get])=>[...graph.levels].some(([id])=>get(graph.byId.get(id))))
      .map(([name])=>name)
    if (lineageGroupFields[options.layer] && !groups.includes(options.layer)) options.layer='Asset'
    const settings = `<div class="lineage-controls">
      ${lineageSelect('View','view',['Graph','Impact analysis'],options.view)}
      ${lineageSelect('Upstream hops','upstream',[0,1,2,3,5,10,20],options.upstream)}
      ${lineageSelect('Downstream hops','downstream',[0,1,2,3,5,10,20],options.downstream)}
      ${options.view==='Graph'?`${lineageSelect('Layer','layer',['Asset','Column','Observability',...groups],options.layer)}
        <label class="lineage-toggle"><input type="checkbox" data-lineage="temporary" ${options.temporary?'checked':''}> Show temporary assets</label>`
        :`${lineageSelect('Direction','direction',[
          ['Upstream','Upstream ('+(graph.upstream.distance.size-1)+')'],
          ['Downstream','Downstream ('+(graph.downstream.distance.size-1)+')']],options.direction)}
        ${lineageSelect('Impact on','level',['Asset','Column'],options.level)}`}
      ${fields.length && (options.view==='Graph'?options.layer==='Column':options.level==='Column')?
        lineageSelect('Trace column','column',[['','All columns'],...fields],options.column):''}
      ${lineageDateControls(options)}
    </div>`
    const snapshot = liveCatalog?.lineageStatus
    const graphView = options.view==='Graph'
    const link = '#lineage?'+new URLSearchParams({asset:asset.id,...(graphView?{}:{view:'impact'})})
    const presentation = graphView ? graphPresentation(graph,options) : null
    if (presentation) presentation.unit = options.layer==='Column' ? 'column' : lineageGroupFields[options.layer] ? 'item' : 'asset'
    const relationList = graphView ? [...new Set(presentation.paths.flatMap(path=>path.relations))] : []
    host.innerHTML = `<div class="lineage-workbench">
      <div class="lineage-heading"><div><h2>${escapeHTML(assetName(asset))}</h2><p>${escapeHTML(assetLocation(asset))}</p></div>
        <div class="lineage-controls"><button class="action" data-add-edge ${liveCatalog?.loaded && !liveCatalog.loading?'':'disabled'}>Add lineage</button>
        <a class="action" href="${escapeHTML(link)}" data-lineage-permalink>Link to this view</a>
        ${asset.type==='DataPipeline'?'<button class="action" data-pipeline-activities>Pipeline activities</button>':''}
        ${options.layer==='Observability' && ['Table','View'].includes(asset.type)?'<button class="action" data-profile>Open data observability</button>':''}</div></div>
      <p class="lineage-status" role="status">${fabricRefreshing()?'Scanning Fabric lineage…':
        snapshot?.scannedAt?`Last Fabric scan ${escapeHTML(new Date(snapshot.scannedAt).toLocaleString())} · ${snapshot.scanned} sources checked · ${snapshot.failed} unavailable`:'Awaiting a Fabric lineage scan.'}
        ${lineageEntryError?' · Saved lineage unavailable.':''}</p>
      ${settings}
      ${options.time!=='All time'?'<small>The date filter uses available observations. Undated relationships remain visible.</small>':''}
      ${graphView?`
        ${presentation.nodes.length?lineageCanvas(presentation):'<p>No column mappings have been collected for this view.</p>'}
        <section aria-label="Relationship evidence"><h3>${options.layer==='Column'?'Column mappings':'Relationships'}</h3>
        ${relationList.length?relationList.map(relation=>lineageEvidence(relation,graph)).join(''):'<p>No relationships to show at this level.</p>'}</section>`
        :'<section data-impact aria-label="Impact analysis"></section>'}</div>`
    for (const control of host.querySelectorAll('.lineage-workbench > .lineage-controls [data-lineage]')) {
      control.onchange=()=>{
        const key=control.dataset.lineage
        options[key] = control.type==='checkbox'?control.checked:typeof lineageDefaults[key]==='number'?Number(control.value):control.value
        draw(key)
      }
    }
    host.querySelector('[data-add-edge]').onclick=()=>editLineage(asset,inventory,undefined,draw)
    host.querySelector('[data-lineage-permalink]').onclick=async event=>{
      if (!navigator.clipboard || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
      const anchor = event.currentTarget
      event.preventDefault()
      try {
        await navigator.clipboard.writeText(anchor.href)
        anchor.textContent='Link copied'
      } catch {
        location.href=anchor.href
      }
    }
    host.querySelector('[data-pipeline-activities]')?.addEventListener('click',()=>showLiveAsset(asset,'Activities'))
    host.querySelector('[data-profile]')?.addEventListener('click',()=>showLiveAsset(asset,'Data Observability'))
    if (graphView) {
      const seeEdge = (source,target)=>{
        const path = presentation.paths.find(row=>row.edge[0]===source && row.edge[1]===target)
        if (!path) return
        const details = host.querySelectorAll('.lineage-relation')
        const entry = details[relationList.indexOf(path.relations[0])]
        if (entry) {entry.open=true;entry.querySelector('summary').focus()}
      }
      dispose = bindLineageCanvas(index=>{
        const node = presentation.nodes[index]
        openLineageAsset(node.asset || node)
      },host,seeEdge)
      const layers = host.querySelector('.lineage-layers')
      if (layers) layers.scrollLeft = scroll || 0
      presentation.layers.forEach(({level,shown,total})=>{
        const row = layers.querySelector('[data-depth="'+level+'"]')
        const more = row.querySelector('[data-layer-more]'), less = row.querySelector('[data-layer-less]')
        const key = options.layer+':'+level
        if (more) more.onclick=()=>{
          options.expandedLayers.set(key,Math.min(shown+lineageLayerSize,total))
          draw(null,level)
        }
        if (less) less.onclick=()=>{
          options.expandedLayers.delete(key)
          draw(null,level)
        }
        if (level===changedLayer) (more || less || row.querySelector('[data-focus-layer]')).focus({preventScroll:true})
      })
      host.querySelectorAll('.lineage-relation').forEach((row,index)=>{
        row.querySelector('[data-edit-edge]')?.addEventListener('click',()=>editLineage(asset,inventory,relationList[index],draw))
      })
    } else {
      bindImpact(host.querySelector('[data-impact]'),graph,options)
    }
    if (focus) host.querySelector('[data-lineage="'+focus+'"]')?.focus()
  }
  draw()
  return ()=>dispose?.()
}

function explorerMarkup() {
  return `<section class="entity-explorer">
    <div class="lineage-heading"><label for="entity-name">Find an asset</label>
      <button class="action" data-lineage-refresh>Refresh from Fabric</button></div>
    <input id="entity-name" type="search" autocomplete="off" placeholder="Search assets by name, type, or workspace">
    <div data-matches></div><div data-graph></div>
    <details class="lineage-import"><summary>Import OpenLineage events</summary>
      <p>Use a JSON file with completed run events. Dataset namespace is <code>fabric://&lt;workspace ID&gt;</code> and dataset name is the exact catalog asset ID.</p>
      <input type="file" accept=".json,application/json" aria-label="OpenLineage JSON file">
      <button class="action" data-import-lineage>Import events</button>
      <p data-import-result role="status"></p>
    </details>
    <details class="lineage-import"><summary>Import dbt or SQL query history</summary>
      <p>Upload a dbt manifest or a T-SQL CSV with <code>query</code> and <code>observed_at</code> columns.</p>
      <div class="lineage-controls">
        ${lineageSelect('Format','import-kind',[['dbt','dbt manifest'],['query-log','SQL query history']], 'dbt')}
        <label>Default database <select aria-label="Default database" data-import-database><option value="">Select a lakehouse or warehouse</option></select></label>
        <label>Lineage file <input type="file" data-import-file accept=".json,.csv,application/json,text/csv"></label>
        <button class="action" data-import-history>Import lineage</button>
      </div><p role="status" data-import-history-result></p>
    </details>
  </section>`
}

function bindEntityExplorer() {
  const host = main.querySelector('.entity-explorer')
  if (!host) return
  const field = host.querySelector('#entity-name'), results = host.querySelector('[data-matches]')
  const graphHost = host.querySelector('[data-graph]'), refreshButton = host.querySelector('[data-lineage-refresh]')
  const database = host.querySelector('[data-import-database]')
  let dispose
  let inventory = liveCatalog?.assets || []
  lineageOptions.view = selected==='Impact Analysis'?'Impact analysis':'Graph'
  function show(asset) {
    dispose?.()
    if (lineageRootId!==asset.id) lineageOptions.expandedLayers.clear()
    lineageRootId = asset.id
    results.replaceChildren()
    field.value = assetName(asset)
    dispose = bindLineageView(graphHost,asset,inventory,lineageOptions)
  }
  function search() {
    dispose?.()
    lineageRootId = null
    const query = field.value.trim().toLowerCase()
    const matches = inventory.filter(asset=>(assetName(asset)+' '+assetLocation(asset)+' '+assetType(asset.type)).toLowerCase().includes(query))
    const exact = matches.filter(asset=>[asset.name,assetName(asset)].some(name=>name.toLowerCase()===query))
    if (query && exact.length===1) {show(exact[0]);return}
    results.replaceChildren()
    if (query) {
      for (const asset of matches.slice(0,30)) {
        const button = document.createElement('button')
        button.dataset.choice = ''
        button.innerHTML = '<b>'+escapeHTML(assetName(asset))+'</b><small>'+
          escapeHTML(assetType(asset.type)+' · '+assetLocation(asset))+'</small>'
        button.onclick = ()=>show(asset)
        results.append(button)
      }
    }
    graphHost.innerHTML='<p class="graph-empty">'+escapeHTML(catalogError || (liveCatalog?.loading && !inventory.length?
      'Loading Fabric inventory…':query?(matches.length?'Select an asset to trace its dependencies.':'No matching assets.'):'Find an asset to explore its lineage.'))+'</p>'
  }
  function refresh() {
    inventory = liveCatalog?.assets || []
    const chosen = database.value
    database.replaceChildren(database.options[0],...inventory.filter(asset=>['Lakehouse','Warehouse'].includes(asset.type))
      .sort((a,b)=>assetLocation(a).localeCompare(assetLocation(b)) || a.name.localeCompare(b.name))
      .map(asset=>new Option(asset.workspace+' / '+asset.name,asset.id)))
    if ([...database.options].some(option=>option.value===chosen)) database.value=chosen
    refreshButton.disabled = fabricRefreshing()
    const current = inventory.find(asset=>asset.id===lineageRootId)
    if (current) show(current)
    else if (lineageRootId && !liveCatalog?.loaded) {
      graphHost.textContent=catalogError || 'Loading the linked Fabric asset…'
    } else search()
  }
  field.oninput=search
  field.onkeydown=event=>{if(event.key==='Enter') results.querySelector('button')?.click()}
  refreshButton.onclick=async()=>{
    refreshButton.disabled=true
    try {
      const response = await fetch('/api/catalog/refresh',{method:'POST'})
      if (!response.ok) throw Error()
      await loadLiveCatalog()
    } catch {
      catalogError='The Fabric refresh could not start.'
      refresh()
    }
  }
  host.querySelector('[data-import-lineage]').onclick=async event=>{
    const button = event.currentTarget
    const result = host.querySelector('[data-import-result]')
    const file = host.querySelector('[aria-label="OpenLineage JSON file"]').files[0]
    if (!file || file.size>2_000_000) {result.textContent='Choose a JSON file under 2 MB.';return}
    button.disabled=true
    try {
      const stats = await lineagePost('openlineage',JSON.parse(await file.text()))
      await loadLineageEntries()
      result.textContent=`${stats.resolved} resolved relationships. ${stats.unresolved} unresolved dataset pairs.`
      refresh()
    } catch (error) {
      result.textContent=error.message
    } finally {
      button.disabled=false
    }
  }
  host.querySelector('[data-import-history]').onclick=async event=>{
    const button = event.currentTarget, result = host.querySelector('[data-import-history-result]')
    const file = host.querySelector('[data-import-file]').files[0]
    if (!database.value || !file || file.size>1_000_000) {
      result.textContent='Choose a default database and a lineage file under 1 MB.'
      return
    }
    button.disabled=true
    try {
      const stats = await lineagePost('import',{kind:host.querySelector('[data-lineage=import-kind]').value,
        scope:database.value,content:await file.text()})
      await loadLineageEntries()
      result.textContent=`${stats.resolved} resolved relationships. ${stats.unresolved} unresolved references.`
      refresh()
    } catch (error) {
      result.textContent=error.message
    } finally {
      button.disabled=false
    }
  }
  refresh()
  document.addEventListener('catalog-loaded',refresh)
  if (!liveCatalog || catalogError) loadLiveCatalog()
  return ()=>{dispose?.();document.removeEventListener('catalog-loaded',refresh)}
}

function renderAssetLineage(body,asset) {
  const options = newLineageOptions()
  let dispose
  const refresh = ()=>{
    dispose?.()
    dispose = bindLineageView(body,asset,liveCatalog?.assets || [asset],options)
  }
  refresh()
  document.addEventListener('catalog-loaded',refresh)
  releaseDatasetCanvas = ()=>{dispose?.();document.removeEventListener('catalog-loaded',refresh)}
}

function platformLineageMarkup() {
  return '<section data-platform-lineage></section>'
}

function bindPlatformLineage() {
  const host = main.querySelector('[data-platform-lineage]')
  if (!host) return
  let dispose, layer = 'Workspace'
  function draw() {
    dispose?.()
    const inventory = liveCatalog?.assets || []
    if (!inventory.length) {
      host.textContent = catalogError || 'Loading the Fabric lineage map…'
      return
    }
    const layers = Object.entries(lineageGroupFields).filter(([,get])=>inventory.some(get)).map(([name])=>name)
    const group = lineageGroupFields[layer]
    const members = new Map()
    const byId = new Map()
    for (const asset of inventory) {
      const name = group(asset)
      if (!name) continue
      const key = JSON.stringify([name,layer==='Lakehouse / Warehouse'?asset.workspace:''])
      if (!members.has(key)) members.set(key,{name,type:layer,members:[]})
      members.get(key).members.push(asset)
      byId.set(asset.id,key)
    }
    const groups = [...members.keys()].sort()
    const indexes = new Map(groups.map((key,index)=>[key,index]))
    const connections = new Map()
    const levels = groups.map((_,index)=>index%Math.ceil(Math.sqrt(groups.length)))
    for (const edge of catalogRelationships(inventory)) {
      const from = indexes.get(byId.get(edge.from)), to = indexes.get(byId.get(edge.to))
      if (from===undefined || to===undefined || from===to) continue
      const key = JSON.stringify([from,to])
      if (!connections.has(key)) connections.set(key,new Set())
      connections.get(key).add(JSON.stringify([edge.from,edge.to]))
    }
    const nodes = groups.map(key=>members.get(key))
    const edges = [...connections.keys()].map(key=>JSON.parse(key))
    host.innerHTML = `<div class="lineage-controls">${lineageSelect('Group by','group',layers,layer)}</div>
      <p class="lineage-status">${nodes.length} groups · ${edges.length} connections between groups</p>
      ${lineageCanvas({nodes,levels,edges,showRoot:false})}
      ${edges.length?'<h3>Connections between groups</h3><ol>'+edges.map(([from,to])=>
        `<li tabindex="-1">${escapeHTML(nodes[from].name)} → ${escapeHTML(nodes[to].name)}
        · ${connections.get(JSON.stringify([from,to])).size} asset connections</li>`).join('')+'</ol>':''}`
    host.querySelector('select').onchange=event=>{layer=event.target.value;draw();host.querySelector('select').focus()}
    dispose = bindLineageCanvas(index=>openLineageAsset(nodes[index]),host,(from,to)=>{
      host.querySelectorAll('li')[edges.findIndex(edge=>edge[0]===from && edge[1]===to)]?.focus()
    })
  }
  draw()
  document.addEventListener('catalog-loaded',draw)
  if (!liveCatalog || catalogError) loadLiveCatalog()
  return ()=>{dispose?.();document.removeEventListener('catalog-loaded',draw)}
}

function lineageWorkflowMarkup() {
  return `<article data-lineage-workflow>
    <div class="lineage-heading"><h2>Fabric lineage refresh</h2>
      <button class="action" data-run-lineage>Run now</button></div>
    <p data-workflow-scan role="status"></p>
    <form class="lineage-controls">
      <label>Refresh interval (minutes)<input name="minutes" type="number" min="0" max="10080" step="1" required></label>
      <button class="action" type="submit">Save schedule</button>
    </form>
    <p><small>Use 0 to pause scheduled runs. The schedule runs while the catalog server is active.</small></p>
    <p data-workflow-schedule role="status"></p>
  </article>`
}

function bindLineageWorkflow() {
  const host = main.querySelector('[data-lineage-workflow]')
  if (!host) return
  const scan = host.querySelector('[data-workflow-scan]')
  const run = host.querySelector('[data-run-lineage]')
  const status = host.querySelector('[data-workflow-schedule]')
  const form = host.querySelector('form'), minutes = form.elements.minutes
  let edited = false
  minutes.oninput=()=>{edited=true}
  async function scheduleStatus(updateInput=false) {
    try {
      const response = await fetch('/api/catalog/lineage/workflow')
      if (!response.ok) throw Error()
      const schedule = await response.json()
      if (updateInput && !edited) minutes.value = schedule.minutes
      status.textContent = schedule.nextRunAt
        ? 'Next scheduled refresh '+new Date(schedule.nextRunAt).toLocaleString() : 'Scheduled refresh is paused.'
    } catch {
      status.textContent='The catalog could not load schedule settings.'
    }
  }
  let wasLoading=false
  function draw() {
    const info = liveCatalog?.lineageStatus
    const loading = fabricRefreshing()
    run.disabled = loading
    scan.textContent = catalogError || (loading ? 'Scanning Fabric for lineage evidence…' : info?.scannedAt
      ? `Last Fabric scan ${new Date(info.scannedAt).toLocaleString()} · ${info.scanned} sources checked · ${info.failed} unavailable`
      : 'Awaiting a Fabric lineage scan.')
    if (wasLoading && !loading) scheduleStatus()
    wasLoading = loading
  }
  run.onclick=async()=>{
    run.disabled=true
    try {
      const response = await fetch('/api/catalog/refresh',{method:'POST'})
      if (!response.ok) throw Error()
      await loadLiveCatalog()
    } catch {
      scan.textContent='The Fabric refresh could not start.'
      run.disabled=false
    }
  }
  form.onsubmit=async event=>{
    event.preventDefault()
    const button = form.querySelector('button')
    button.disabled=true
    try {
      await lineagePost('workflow',{minutes:minutes.valueAsNumber})
      edited=false
      await scheduleStatus(true)
    } catch (error) {
      status.textContent=error.message
    } finally {
      button.disabled=false
    }
  }
  draw()
  scheduleStatus(true)
  document.addEventListener('catalog-loaded',draw)
  if (!liveCatalog || catalogError) loadLiveCatalog()
  const poll = setInterval(()=>{if (!fabricRefreshing()) loadLiveCatalog()},15000)
  return ()=>{clearInterval(poll);document.removeEventListener('catalog-loaded',draw)}
}
