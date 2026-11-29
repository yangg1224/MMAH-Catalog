const main = document.querySelector('#main')
const nav = document.querySelector('#nav')
const panel = document.querySelector('#panel')
const explorer = document.querySelector('#explorer')
const shell = document.querySelector('.shell')
const assets = [
  ['Report', 'MPDR Validity Error Log', 'Shows MPDR validity check results.'],
  ['Semantic Model', 'model_errors_MPDR_silver', 'Direct Lake model with 12 source column mappings for the postal code error table.'],
  ['Table', 'errors.errors_postal_code', 'The error table snapshot contains 3,777 flagged rows.'],
  ['Lakehouse', 'lh_MPDR_silver', 'The dbo and errors schemas contain 25 visible tables or views.']
]
const catalog = {
  Home: ['My Data', 'Workspace Overview'],
  'Explore': [],
  'Lineage': ['Asset Lineage', 'Impact Analysis', 'Platform Map', 'Workflow'],
  'Observability': ['Quality Overview', 'Test Cases', 'Test Suites', 'Incidents', 'Alerts', 'Test Library'],
  'Insights': ['Asset Analytics', 'App Analytics', 'KPI'],
  'Governance': ['Glossary', 'Ontology', 'Classifications', 'Metrics', 'Bulk Column Operations', 'Workflows'],
  'Context Center': ['Overview', 'Articles', 'Documents', 'Memories', 'Archive']
}
const seeds = {
  'Test Cases': ['Postal Code Format Check'], 'Test Suites': ['MPDR Validity Checks'],
  'Incidents': ['Postal Code Records Pending Review'], 'Alerts': ['Quality Check Failure Notification'],
  'Test Library': ['Pattern Match', 'Not Null Check', 'Uniqueness Check'],
  'App Analytics': ['Asset Access History'], 'KPI': ['Asset Description Coverage', 'Owner Coverage'],
  'Glossary': ['Postal Code', 'Validity Check'], 'Classifications': ['Internal Use', 'Quality Record'],
  'Metrics': ['Flagged Row Count'], 'Workflows': ['Glossary Review', 'Quality Incident Response'],
  'Articles': ['How to Read the MPDR Validity Report'], 'Documents': ['MPDR Asset Guide'],
  'Memories': ['Where is the postal code error table?'], 'Archive': []
}
const storageKey = 'fabric-catalog-preview-records'
let records
try { records = JSON.parse(localStorage.getItem(storageKey)) || {} } catch { records = {} }
let active = location.hash.split('?')[0]==='#lineage' ? 'Lineage' : 'Home'
let selected = active==='Lineage' && lineageLink.get('view')==='impact' ? 'Impact Analysis' : catalog[active][0]
let currentAsset = 0
let assetTab = 'Overview'
const assetTabs = ['Overview', 'Columns', 'Sample Data', 'Queries', 'Observability', 'Lineage', 'Contract', 'Custom Properties', 'Version History']
const escapeHTML = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]))
const row = (name, tag, handler) => '<button class="row" '+handler+'><span class="type">'+escapeHTML(tag)+'</span><b>'+escapeHTML(name)+'</b><span>↗</span></button>'
function selectModule(module, sub) {
  active = module
  selected = sub || catalog[module][0]
  render()
  window.scrollTo({top:0, behavior:'instant'})
}
function openAsset(index, tab = 'Overview') {
  currentAsset = index
  assetTab = tab
  active = 'Asset Details'
  render()
}
function assetView() {
  const [type,name,description] = assets[currentAsset]
  const content = {
    'Overview': '<p>'+description+'</p>',
    'Columns': currentAsset === 1 || currentAsset === 2 ? '<p>The semantic model definition has 12 verified source column mappings.</p>' : '<p>Select the semantic model or source table in the lineage to view column information.</p>',
    'Lineage': lineageCanvas(),
    'Observability': quality(),
    'Sample Data': '<p>No sample rows are available in this preview.</p>',
    'Queries': '<p>Query Insights exposes SQL execution times and durations.</p>',
    'Contract': '<p>This example contract requires postal codes to pass a format check.</p>',
    'Version History': '<p>The verified asset snapshot is the only version in this preview.</p>',
    'Custom Properties': recordView('Custom Properties')
  }
  return '<p class="crumb"><button class="action" onclick="selectModule(\'Explore\')">Back to Explore</button>　'+type+'</p><h1>'+name+'</h1>'+tabBar(assetTabs,assetTab,'asset')+'<article>'+content[assetTab]+'</article>'
}
function tabBar(tabs, value, kind) {
  return '<div class="tabs" role="tablist">'+tabs.map((tab,index)=>'<button role="tab" aria-selected="'+(value===tab)+'" onclick="chooseTab('+index+',\''+kind+'\')">'+tab+'</button>').join('')+'</div>'
}
function chooseTab(index, kind) {
  if (kind==='asset') assetTab = assetTabs[index]
  else selected = catalog[active][index]
  render()
}
function quality() {
  return '<div class="stack"><div><small>Verified snapshot · Error table row count</small><div class="metric">3,777</div></div><button class="action" onclick="openAsset(2)">View error table</button><button class="action" onclick="selectModule(\'Observability\',\'Test Cases\')">Open test cases</button><button class="action" onclick="selectModule(\'Observability\',\'Incidents\')">View related incidents</button></div>'
}
function recordView(key) {
  const items = [...(seeds[key] || []), ...(records[key] || [])]
  return '<section><div class="section-head"><h2>'+key+'</h2></div>'+
    (items.length ? items.map((item,index)=>row(item,'Example','onclick="showRecord('+index+')"')).join('') : '<p>No local records yet.</p>')+'</section>'
}
function currentKey() { return active === 'Asset Details' ? assetTab : selected }
function showRecord(index) {
  const key = currentKey()
  const name = [...(seeds[key] || []), ...(records[key] || [])][index]
  panel.innerHTML = '<small>Local example · '+escapeHTML(key)+'</small><h2>'+escapeHTML(name)+'</h2>'+
    (['Test Cases','Test Suites','Incidents'].includes(key)?'<p><button onclick="panel.close(); openAsset(2)">Open related source table</button></p>':'')+
    '<button onclick="panel.close()">Close</button>'
  panel.showModal()
}
let releaseLineageCanvas
const navigationButtons = Object.keys(catalog).map(name => {
  if (name==='Explore') {
    const register=document.createElement('a')
    register.href='/register/'
    register.textContent='Register a dataset'
    nav.append(register)
  }
  const button = document.createElement('button')
  button.type = 'button'
  button.textContent = name
  button.onclick = () => selectModule(name)
  nav.append(button)
  return [name, button]
})

function renderNavigation() {
  const current = ['Live Asset', 'Asset Details'].includes(active) ? 'Explore' : active
  for (const [name, button] of navigationButtons) {
    if (name === current) button.setAttribute('aria-current', active === name ? 'page' : 'location')
    else button.removeAttribute('aria-current')
  }
}

function render() {
  releaseLineageCanvas?.()
  releaseDatasetCanvas?.()
  renderNavigation()
  if (active === 'Home') {
    explorer.hidden = false
    shell.hidden = true
    requestAnimationFrame(() => window.dispatchEvent(new Event('resize')))
    return
  }
  explorer.hidden = true
  shell.hidden = false
  if (active==='Live Asset') { main.innerHTML=liveAssetView(); bindLiveAsset(); return }
  if (active==='Asset Details') { main.innerHTML=assetView(); releaseLineageCanvas=bindLineageCanvas(); return }
  const views = {
    'My Data': liveCatalogMarkup(),
    'Workspace Overview': '<div class="cards">'+[['24','Lakehouse'],['15','Pipeline'],['6','Semantic Model'],['3','Report']].map(([value,label])=>'<article><small>'+label+'</small><h2>'+value+'</h2></article>').join('')+'</div>',
    'Asset Lineage': explorerMarkup(),
    'Impact Analysis': explorerMarkup(),
    'Platform Map': platformLineageMarkup(),
    'Workflow': lineageWorkflowMarkup(),
    'Quality Overview': '<article>'+quality()+'</article>',
    'Asset Analytics': '<article><h2>Workspace asset snapshot</h2><p>24 lakehouses, 2 warehouses, 48 notebooks, 18 dataflows, 15 pipelines, 6 semantic models, and 3 reports.</p></article>',
    'Ontology': '<article><p>Example relationship: Municipal Planning → MPDR Quality Data Product → Postal Code Check</p></article>',
    'Bulk Column Operations': '<article><p>Select a cataloged table to view column mappings.</p>'+row(assets[2][1],'Table','onclick="openAsset(2,\'Columns\')"')+'</article>'
  }
  const overview =
    '<article><p><a href="https://dev.azure.com/devops-MMAHSFabric-0000/MMAH-HPPD/_wiki/wikis/MMAH-HPPD-DAB.wiki?pagePath=%2FMetadata%20Management">Open the Azure DevOps documentation wiki</a></p>'+
    ['Articles','Documents','Memories','Archive'].map(key=>row(key,'Knowledge Base','onclick="selectModule(\'Context Center\',\''+key+'\')"')).join('')+'</article>'
  const heading = '<p class="crumb"><button class="asset-link" onclick="selectModule(&quot;Home&quot;)">Home</button> / '+active+'</p><h1>'+active+'</h1>'
  main.innerHTML = heading + (active==='Explore' ? liveCatalogMarkup() :
    tabBar(catalog[active],selected,'module') + (selected==='Overview' ? overview : views[selected] || '<article>'+recordView(selected)+'</article>'))
  releaseLineageCanvas=bindEntityExplorer() || bindPlatformLineage() || bindLineageWorkflow() || bindLineageCanvas()
  bindLiveCatalog()
}
render()
