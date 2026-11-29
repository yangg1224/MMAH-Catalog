let liveCatalog = null
let requestedAssetId = new URLSearchParams(location.search).get('asset')
let catalogError = ''
let scannedLineage = []
let monitor = null
let livePage = 0
let selectedLakehouse = ''
let savedSearch = null
let previewId = null
const pageSize = 25

function fabricRefreshing() {
  return Boolean(liveCatalog?.loading || liveCatalog?.lineageLoading)
}

function liveCatalogMarkup() {
  return `<article id="live-catalog" class="catalog-browser">
    <div class="catalog-heading">
      <h2>Explore assets</h2>
      <button class="action" data-refresh>↻ Refresh</button>
    </div>
    <div class="live-controls">
      <input type="search" aria-label="Search Fabric assets" placeholder="Search assets, schemas, or lakehouses">
      <select aria-label="Workspace"><option value="">All workspaces</option></select>
      <select aria-label="Asset type"><option value="">All asset types</option></select>
      <select aria-label="Sort by"><option value="asc">Name A–Z</option><option value="desc">Name Z–A</option></select>
    </div>
    <details class="register-filters"><summary>Gold registration filters</summary>
      <label>Status <select data-reg-status><option value="">All assets</option><option>Registration required</option><option>Registered</option><option>Schema changed</option><option>Registration unknown</option></select></label>
      <label>Columns <select data-reg-column><option value="">All columns</option><option>Personal information</option><option>Undocumented</option></select></label>
      <label>Owner, steward, classification, provider or frequency <input data-reg-business type="text"></label>
    </details>
    <div class="catalog-split">
      <aside class="estate" aria-label="Browse catalog">
        <h3>Browse by type</h3><div data-types></div>
        <h3>Workspaces</h3><div data-workspaces></div>
        <div data-lakehouses></div>
      </aside>
      <div class="catalog-content">
        <div class="result-status"><p role="status" data-status></p><button class="action" data-clear hidden>Clear filters</button></div>
        <details class="coverage" hidden><summary>Coverage details</summary><ul></ul></details>
        <div class="catalog-results" aria-label="Asset results" data-results></div>
        <div class="live-pages"><small data-page></small><div><button class="action" data-previous>Previous</button> <button class="action" data-next>Next</button></div></div>
      </div>
      <aside class="catalog-preview" aria-label="Selected asset" aria-live="polite" data-preview hidden></aside>
    </div>
  </article>`
}

function bindLiveCatalog() {
  const root = document.querySelector('#live-catalog')
  if (!root) return
  livePage = 0
  selectedLakehouse = savedSearch?.lakehouse || ''
  const query = root.querySelector('input')
  const [workspace, type, sort] = root.querySelectorAll('select')
  for (const control of [query, workspace, type, sort, ...root.querySelectorAll('.register-filters input,.register-filters select')]) {
    control.oninput = () => {
      if (control === workspace) selectedLakehouse = ''
      livePage = 0
      drawLiveCatalog()
    }
  }
  root.querySelector('[data-clear]').onclick = () => {
    root.querySelectorAll('.register-filters input,.register-filters select').forEach(control=>control.value='')
    query.value = workspace.value = type.value = selectedLakehouse = ''
    livePage = 0
    drawLiveCatalog()
  }
  root.querySelector('[data-previous]').onclick = () => { livePage--; drawLiveCatalog() }
  root.querySelector('[data-next]').onclick = () => { livePage++; drawLiveCatalog() }
  root.querySelector('[data-refresh]').onclick = async () => {
    try {
      const response = await fetch('/api/catalog/refresh', { method:'POST' })
      if (!response.ok) throw new Error()
      await loadLiveCatalog()
    } catch {
      catalogError = 'Refresh failed. Check that the local catalog server is running.'
      drawLiveCatalog()
    }
  }
  if (savedSearch) {
    updateChoices(workspace, (liveCatalog?.assets || []).map(asset=>asset.workspace))
    updateChoices(type, (liveCatalog?.assets || []).map(asset=>asset.type))
    query.value = savedSearch.query
    workspace.value = savedSearch.workspace
    type.value = savedSearch.type
    sort.value = savedSearch.sort
    for (const [key,value] of Object.entries(savedSearch.filters || {})) root.querySelector('[data-reg-'+key+']').value=value
    livePage = savedSearch.page
    savedSearch = null
  }
  drawLiveCatalog()
  loadLiveCatalog()
}

async function loadLiveCatalog() {
  clearTimeout(monitor)
  try {
    const response = await fetch('/api/catalog')
    if (!response.ok) throw new Error()
    liveCatalog = await response.json()
    if (requestedAssetId && active === 'Explore') {
      const asset = liveCatalog.assets.find(item => item.id === requestedAssetId)
      if (asset) {
        requestedAssetId = null
        await showLiveAsset(asset)
      } else if (liveCatalog.loaded && !liveCatalog.loading) {
        catalogError = 'This dataset is unavailable in the current catalog scan.'
        drawLiveCatalog()
        return
      }
    }
    if (!scannedLineage.length) {
      const scan = await fetch('lineage-snapshot.json', {cache:'no-store'}).catch(()=>null)
      if (scan?.ok) {
        const snapshot = await scan.json().catch(()=>null)
        if (Array.isArray(snapshot?.edges)) scannedLineage = snapshot.edges.map(edge=>({
          ...edge, kind:edge.label.startsWith('Calls')?'calls':'data', observedAt:snapshot.scannedAt, stale:true
        }))
      }
    }
    await loadLineageEntries()
    catalogError = ''
    if (fabricRefreshing()) monitor = setTimeout(loadLiveCatalog, 1800)
  } catch {
    catalogError = 'Live catalog unavailable. Start the local catalog server to load Fabric assets.'
  }
  drawLiveCatalog()
  document.dispatchEvent(new Event("catalog-loaded"))
}

function updateChoices(control, choices) {
  const previous = control.value
  const first = control.options[0]
  const next = [...new Set(choices)].sort()
  if (Array.from(control.options).slice(1).map(option=>option.value).join('\n') === next.join('\n')) return
  control.replaceChildren(first, ...next.map(value=>new Option(assetType(value),value)))
  control.value = next.includes(previous) ? previous : ''
}

function assetType(value) {
  return ({SemanticModel:'Semantic Model', DataPipeline:'Data Pipeline', TridentNotebook:'Notebook', Dataflow:'Dataflow'})[value] || value
}

function renderFacet(container, choices, current, onSelect) {
  container.replaceChildren(...choices.map(({value, label, count}) => {
    const button = document.createElement('button')
    button.className = 'catalog-facet'
    button.type = 'button'
    button.setAttribute('aria-pressed', String(value === current))
    const name = document.createElement('span')
    name.textContent = label
    button.append(name)
    if (count !== undefined) {
      const total = document.createElement('small')
      total.textContent = count.toLocaleString()
      button.append(total)
    }
    button.onclick = () => {
      onSelect(value)
      livePage = 0
      drawLiveCatalog()
      container.querySelector('[aria-pressed="true"]')?.focus()
    }
    return button
  }))
}

function countChoices(assets, key) {
  const totals = new Map()
  for (const asset of assets) totals.set(asset[key], (totals.get(asset[key]) || 0) + 1)
  return [...totals].sort(([a],[b])=>a.localeCompare(b)).map(([value,count])=>({value,label:assetType(value),count}))
}

function registrationFilters(root) {
  return Object.fromEntries(['status','column','business'].map(key=>[key,root.querySelector('[data-reg-'+key+']').value]))
}

function matchingColumns(asset, criterion) {
  return (asset.registration?.columns || []).filter(column=>criterion==='Personal information' ?
    column.personal_information===true : !column.description_en)
}

function drawLiveCatalog() {
  const root = document.querySelector('#live-catalog')
  if (!root) return
  const [workspace, type, sort] = root.querySelectorAll('select')
  const all = liveCatalog?.assets || []
  updateChoices(workspace, all.map(asset=>asset.workspace))
  updateChoices(type, all.map(asset=>asset.type))
  const search = root.querySelector('input').value.trim()
  const query = search.toLowerCase().split(/\s+/)
  const scoped = all.filter(asset=>!workspace.value || asset.workspace===workspace.value)
  const lakehouses = workspace.value ? scoped.filter(asset=>asset.type==='Lakehouse') : []
  const typeOptions = [{value:'',label:'All assets',count:scoped.length},...countChoices(scoped,'type')]
  renderFacet(root.querySelector('[data-types]'),typeOptions,type.value,value=>{type.value=value})
  renderFacet(root.querySelector('[data-workspaces]'),[{value:'',label:'All workspaces'},...countChoices(all,'workspace')],workspace.value,value=>{
    workspace.value=value
    selectedLakehouse=''
  })
  const lakehouseFacet = root.querySelector('[data-lakehouses]')
  lakehouseFacet.replaceChildren()
  if (lakehouses.length) {
    const heading=document.createElement('h3')
    heading.textContent='Lakehouses'
    const choices=document.createElement('div')
    lakehouseFacet.append(heading,choices)
    renderFacet(choices,[{value:'',label:'All lakehouses'},...lakehouses.map(asset=>({value:asset.id,label:asset.name})).sort((a,b)=>a.label.localeCompare(b.label))],selectedLakehouse,value=>{
      selectedLakehouse=value
      type.value=''
    })
  }
  const registrationFilter = registrationFilters(root)
  root.querySelector('[data-clear]').hidden = !search && !workspace.value && !type.value && !selectedLakehouse && !Object.values(registrationFilter).some(Boolean)
  const matches = all.filter(asset => {
    const registration = asset.registration
    if (registrationFilter.status && registration?.status!==registrationFilter.status) return false
    if (registrationFilter.column && !matchingColumns(asset,registrationFilter.column).length) return false
    const business = ['owner','steward','classification','source_provider','schedule'].map(k=>registration?.record[k] || '').join(' ')
    if (!business.toLowerCase().includes(registrationFilter.business.trim().toLowerCase())) return false
    const columnText = (registration?.columns || []).map(c=>[c.name,c.description_en,c.description_fr].join(' ')).join(' ')
    const searchable = [business,columnText,asset.name, asset.schema && asset.schema+'.'+asset.name, asset.schema, asset.parent, asset.workspace, assetType(asset.type), asset.description].join(' ').toLowerCase()
    return (!workspace.value || workspace.value===asset.workspace) &&
      (!type.value || type.value===asset.type) && (!selectedLakehouse || asset.id===selectedLakehouse || asset.parentId===selectedLakehouse) && query.every(term=>searchable.includes(term))
  }).sort((a,b)=>(sort.value==='desc'?-1:1)*a.name.localeCompare(b.name))
  const status = liveCatalog?.loading ? `Loading Fabric inventory · ${liveCatalog.scanned} of ${liveCatalog.total} SQL endpoints scanned` : liveCatalog?.loaded ? `${matches.length.toLocaleString()} matching assets` : 'Connecting to Fabric…'
  root.querySelector('[data-status]').textContent = catalogError || status
  root.querySelector('[data-refresh]').disabled = fabricRefreshing()
  const coverage = root.querySelector('.coverage')
  const issues = liveCatalog?.issues || []
  coverage.hidden = issues.length === 0
  coverage.querySelector('summary').textContent = `Coverage details · ${issues.length} sources unavailable`
  coverage.querySelector('ul').innerHTML = issues.map(issue=>'<li>'+escapeHTML(issue)+'</li>').join('')
  livePage = Math.max(0,Math.min(livePage,Math.ceil(matches.length/pageSize)-1))
  const offset = livePage*pageSize
  const visible = matches.slice(offset,offset+pageSize)
  const results = root.querySelector('[data-results]')
  results.innerHTML = visible.map((asset,index) => `<article class="asset-card" data-result="${index}">
    <div class="asset-path">${escapeHTML(assetLocation(asset))}</div>
    ${asset.registration ? '<strong class="registration-flag">'+escapeHTML(asset.registration.status)+'</strong>' : ''}
    ${registrationFilter.column ? '<p>Matching columns · '+escapeHTML(matchingColumns(asset,registrationFilter.column).map(c=>c.name).join(', '))+'</p>' : ''}
    <div class="asset-card-title"><button class="asset-link" type="button" data-record>${escapeHTML(assetName(asset))}</button>
    <span class="type">${escapeHTML(assetType(asset.type))}</span></div>
    ${asset.description ? '<p>'+escapeHTML(asset.description)+'</p>' : ''}
  </article>`).join('') || (liveCatalog?.loaded && !liveCatalog.loading ? '<p class="catalog-empty">No matching assets.</p>' : '')
  const cards = [...results.querySelectorAll('[data-result]')]
  const previewPane = root.querySelector('[data-preview]')

  function selectPreview(asset) {
    cards.forEach((card,index)=>{
      const selected = visible[index] === asset
      card.classList.toggle('selected', selected)
      const title = card.querySelector('[data-record]')
      if (selected) title.setAttribute('aria-current','true')
      else title.removeAttribute('aria-current')
    })
    previewPane.hidden = !asset
    previewPane.innerHTML = asset ? `<small>${escapeHTML(assetType(asset.type))}</small>
      <h3><button type="button" class="asset-link">${escapeHTML(assetName(asset))}</button></h3>
      <p>${escapeHTML(assetLocation(asset))}</p>
      ${asset.description ? '<p>'+escapeHTML(asset.description)+'</p>' : ''}
      ${Number.isInteger(asset.columnCount) ? '<p>'+asset.columnCount+' columns</p>' : ''}
      <button class="action">Open details</button>` : ''
    if (asset) previewPane.querySelectorAll('button').forEach(button=>{
      button.onclick=()=>openResult(asset)
    })
  }

  function openResult(asset) {
    previewId = asset.id
    showLiveAsset(asset)
  }

  results.onclick = event => {
    const card = event.target.closest('[data-result]')
    if (!card) return
    const asset = visible[Number(card.dataset.result)]
    if (event.target.closest('[data-record]')) {
      openResult(asset)
    } else if (!window.getSelection()?.toString()) {
      previewId = asset.id
      selectPreview(asset)
    }
  }
  selectPreview(visible.find(asset => asset.id === previewId) || visible[0])
  root.querySelector('[data-page]').textContent = matches.length ? `${offset+1}–${offset+visible.length} of ${matches.length}` : ''
  root.querySelector('[data-previous]').disabled = livePage===0
  root.querySelector('[data-next]').disabled = offset+visible.length>=matches.length
}

function assetName(asset) { return asset.schema ? asset.schema+'.'+asset.name : asset.name }

function assetLocation(asset) {
  return [asset.workspace,asset.parent,asset.schema].filter(Boolean).join(' / ')
}

let detailedAsset
let detailTab
let detailError = false
let detailRequest = 0

async function showLiveAsset(asset, initialTab) {
  const root = document.querySelector('#live-catalog')
  if (root) {
    const [workspace,type,sort] = root.querySelectorAll('select')
    savedSearch = {query:root.querySelector('input').value,workspace:workspace.value,type:type.value,
      sort:sort.value,lakehouse:selectedLakehouse,page:livePage, filters:registrationFilters(root)}
  }
  detailedAsset = asset
  detailTab = initialTab || (['Table','View'].includes(asset.type) ? 'Columns' : 'Overview')
  detailError = false
  active = 'Live Asset'
  render()
  main.querySelector('h1').focus()
  const request = ++detailRequest
  try {
    const response = await fetch('/api/catalog/asset?'+new URLSearchParams({id:asset.id}))
    if (!response.ok) throw new Error()
    const result = await response.json()
    if (request !== detailRequest || active !== 'Live Asset') return
    detailedAsset = result
  } catch {
    if (request !== detailRequest || active !== 'Live Asset') return
    detailError = true
  }
  updateAssetBody()
}

function liveAssetView() {
  const asset = detailedAsset
  const tabs = ['Overview', ...(asset.registration ? ['Registration'] : []), ...(asset.type==='DataPipeline' ? ['Activities'] : []),
    ...Object.keys(assetInfoTabs[asset.type] || {}),
    ...(isDataset(asset) ? datasetTabs : ['Lineage']), 'Related assets']
  const property = (name,value) => value ? '<div><dt>'+name+'</dt><dd>'+escapeHTML(value)+'</dd></div>' : ''
  return `<section class="dataset-header">
    <button class="asset-link" data-back>← Back to Explore</button>
    <p class="asset-path">${escapeHTML(assetLocation(asset))}</p>
    <h1 tabindex="-1">${escapeHTML(assetName(asset))}</h1>
    <dl>${property('Type',assetType(asset.type))}${property('Workspace',asset.workspace)}
    ${property('Source item',asset.parent)}${property('Schema',asset.schema)}
    <span data-governance>${isDataset(asset) ? governanceFields(asset) : ''}</span></dl>
  </section>
  <div class="tabs dataset-tabs" role="tablist" aria-label="Asset details">
    ${tabs.map(tab=>`<button role="tab" aria-selected="${tab===detailTab}" data-detail-tab="${tab}">${tab}${tab==='Columns' && Number.isInteger(asset.columnCount) ? ` (${asset.columnCount})` : ''}</button>`).join('')}
  </div><div class="dataset-body" data-detail-body></div>`
}

function bindLiveAsset() {
  main.querySelector('[data-back]').onclick=()=>selectModule('Explore')
  main.querySelectorAll('[data-detail-tab]').forEach(button=>{
    button.onclick=()=>{
      detailTab=button.dataset.detailTab
      main.querySelectorAll('[data-detail-tab]').forEach(tab=>tab.setAttribute('aria-selected',String(tab===button)))
      updateAssetBody()
    }
  })
  updateAssetBody()
}

let releaseDatasetCanvas
function updateAssetBody() {
  releaseDatasetCanvas?.()
  releaseDatasetCanvas = undefined
  const body=main.querySelector('[data-detail-body]')
  if (!body) return
  const asset=detailedAsset
  if (detailTab==='Registration') {
    const {record,status,columns,changes}=asset.registration
    body.innerHTML='<article><h2>'+escapeHTML(status)+'</h2>'+
      (asset.registration.stale ? '<p>Registration source unavailable. Showing the last available information.</p>' : '')+
      (record.dataset_id ? assetInfoFields([['Dataset',record.name],['Description',record.description],['Owner',record.owner],
        ['Steward',record.steward],['Classification',record.classification],['Retention',record.retention],
        ['Provider',record.source_provider],['Frequency',record.schedule],['Version',record.active_schema_version],
        ['Approval',record.approval]]) : '')+
      (changes.length ? '<h3>Schema differences</h3><ul>'+changes.map(c=>'<li>'+escapeHTML(c)+'</li>').join('')+'</ul>' : '')+
      '<h3>Gold columns</h3>'+assetInfoTable(['Column','English description','French description','Personal information'],
        columns.map(c=>[c.name,c.description_en,c.description_fr,c.personal_information==null ? null : c.personal_information?'Yes':'No']),
        'No indexed columns.')+'</article>'
    return
  }
  if (detailTab==='Activities') {
    renderPipelineActivities(body,asset)
    return
  }
  const section = assetInfoTabs[asset.type]?.[detailTab]
  if (section) {
    renderAssetInfo(body,asset,detailTab,section)
    return
  }
  if (detailTab==='Overview') {
    renderAssetOverview(body,asset)
    return
  }
  if (detailTab==='Columns') {
    if (!asset.columns) {
      body.innerHTML=`<article role="status">${detailError?'Column metadata could not be loaded.':'Loading column metadata…'}</article>`
      return
    }
    const columns = asset.columns.map(column=>{
      const length = column.length===-1 ? 'MAX' : column.length
      const type = length!=null ? `${column.dataType}(${length})` :
        ['decimal','numeric'].includes(column.dataType) && column.precision!=null ?
          `${column.dataType}(${column.precision}, ${column.scale ?? 0})` : column.dataType
      return [column.position ?? '—',column.name,type,column.nullable?'Yes':'No']
    })
    body.innerHTML='<article><h2>Columns <small>'+columns.length+'</small></h2>'+
      assetInfoTable(['Position','Name','Data type','Nullable'],columns,'No columns were returned by the SQL endpoint.')+'</article>'
    return
  }
  if (detailTab==='Lineage') { renderAssetLineage(body,asset); return }
  if (datasetTabs.includes(detailTab)) { renderDatasetTab(body,asset); return }
  const related=relatedCatalogAssets(asset)
  body.innerHTML='<article><h2>Related catalog assets</h2>'+(related.length ?
    related.map((item,index)=>`<button class="row" data-related="${index}"><b>${escapeHTML(assetName(item))}</b><small>${escapeHTML(assetType(item.type))}</small></button>`).join('') :
    '<p>No related assets are indexed for this item.</p>')+'</article>'
  body.querySelectorAll('[data-related]').forEach(button=>{
    button.onclick=()=>showLiveAsset(related[Number(button.dataset.related)])
  })
}


const pipelineDefinitions = new Map()

async function renderPipelineActivities(body,asset) {
  body.innerHTML='<article><h2>Pipeline activities</h2><p role="status">Loading the Fabric pipeline definition…</p></article>'
  const article = body.querySelector('article')
  let request = pipelineDefinitions.get(asset.id)
  if (!request) {
    request = fetch('/api/catalog/pipeline/activities?'+new URLSearchParams({id:asset.id}))
      .then(response => {
        if (!response.ok) throw Error('The pipeline definition is unavailable.')
        return response.json()
      }).then(definition => {
        if (definition.error) throw Error(definition.error)
        return definition
      })
    pipelineDefinitions.set(asset.id,request)
  }
  try {
    const {nodes,edges,description,parameters,variables} = await request
    if (!article.isConnected) return
    const declarations = (title,entries) => entries?.length ? `<div><h3>${title}</h3><ul>${entries.map(entry=>
      '<li>'+escapeHTML(entry.name)+(entry.type ? ' · '+escapeHTML(entry.type) : '')+
      (entry.hasDefault ? ' · Default configured' : '')+'</li>').join('')}</ul></div>` : ''
    const configuration = declarations('Parameters',parameters)+declarations('Variables',variables)
    const summary = '<h2>Pipeline activities</h2>'+(description ? '<p>'+escapeHTML(description)+'</p>' : '')+
      '<p>'+nodes.length+' configured activities · Fabric pipeline definition</p>'+
      (configuration ? '<details class="pipeline-config"><summary>Pipeline parameters and variables</summary>'+configuration+'</details>' : '')
    if (!nodes.length) {
      article.innerHTML=summary+'<p>This pipeline has no configured activities.</p>'
      return
    }
    const prerequisites = nodes.map(()=>[])
    for (const edge of edges) prerequisites[edge.to].push(edge)
    const ranks = new Map()
    function rank(index, ancestors = new Set()) {
      if (ranks.has(index)) return ranks.get(index)
      if (ancestors.has(index)) return 0
      ancestors.add(index)
      const value = Math.max(0,...prerequisites[index].map(edge=>1+rank(edge.from,ancestors)))
      ancestors.delete(index)
      ranks.set(index,value)
      return value
    }
    const graph = {nodes, edges:edges.map(edge=>[edge.from,edge.to]), levels:nodes.map((_,index)=>rank(index))}
    article.innerHTML=summary+lineageCanvas(graph,true)+
      '<section class="pipeline-inspector"><label for="pipeline-activity">Inspect an activity</label>'+
      '<select id="pipeline-activity"></select><div class="pipeline-selection" aria-live="polite"></div></section>'
    const selected = article.querySelector('.pipeline-selection')
    const chooser = article.querySelector('select')
    chooser.replaceChildren(...nodes.map((node,index)=>new Option(
      node.scope ? node.scope+' / '+node.name : node.name,index)))
    const policyLabels = {timeout:'Timeout',retry:'Retry attempts',retryIntervalInSeconds:'Retry interval (seconds)',
      secureInput:'Secure input logging',secureOutput:'Secure output logging'}
    function select(index) {
      const node = nodes[index]
      chooser.value=index
      const fields = [['Activity type',assetType(node.type)],['Configured state',node.state]]
      if (node.scope) fields.push(['Branch',node.scope])
      if (node.inactiveResult) fields.push(['Result when inactive',node.inactiveResult])
      for (const [key,value] of Object.entries(node.policy || {})) {
        fields.push([policyLabels[key],typeof value==='boolean' ? (value ? 'Enabled' : 'Disabled') : value])
      }
      if (node.parameterNames?.length) fields.push(['Parameters passed',node.parameterNames.join(', ')])
      const configurationFields = fields.map(([name,value])=>
        '<div><dt>'+escapeHTML(name)+'</dt><dd>'+escapeHTML(value)+'</dd></div>').join('')
      const references = (node.references || []).map(ref=>({
        ref, asset:(liveCatalog?.assets || []).find(item=>item.id===ref.id && item.workspaceId===ref.workspaceId)
      }))
      const referencedItems = references.map(({ref,asset},i)=>'<li>'+(asset ?
        '<button type="button" class="asset-link" data-referenced-item="'+i+'">'+escapeHTML(assetName(asset))+'</button>' :
        escapeHTML(assetType(ref.type)+' · '+ref.id))+'</li>').join('')
      selected.innerHTML='<h3>'+escapeHTML(node.name)+'</h3>'+
        (node.description ? '<p>'+escapeHTML(node.description)+'</p>' : '')+'<dl>'+configurationFields+'</dl>'+
        (referencedItems ? '<h4>Referenced items</h4><ul>'+referencedItems+'</ul>' : '')+
        (prerequisites[index].length ? '<h4>Prerequisites</h4><ul>'+prerequisites[index].map(edge=>
          '<li>'+escapeHTML(nodes[edge.from].name)+' · '+escapeHTML(edge.label)+'</li>').join('')+'</ul>' : '')
      selected.querySelectorAll('[data-referenced-item]').forEach(button=>{
        button.onclick=()=>showLiveAsset(references[Number(button.dataset.referencedItem)].asset)
      })
    }
    chooser.onchange=()=>select(Number(chooser.value))
    releaseDatasetCanvas=bindLineageCanvas(select)
    select(0)
  } catch (error) {
    if (pipelineDefinitions.get(asset.id)===request) pipelineDefinitions.delete(asset.id)
    if (!article.isConnected) return
    article.innerHTML='<h2>Pipeline activities</h2><p role="status"></p>'
    article.querySelector('[role=status]').textContent=error.message
    const retry = document.createElement('button')
    retry.className='action'
    retry.textContent='Retry'
    retry.onclick=()=>renderPipelineActivities(body,asset)
    article.append(retry)
  }
}
