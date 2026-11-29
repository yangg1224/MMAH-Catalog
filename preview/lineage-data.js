const lineageDefaults = {
  view:'Graph', upstream:3, downstream:3, layer:'Asset',
  direction:'Downstream', level:'Asset', time:'All time', from:'', to:'', temporary:true, column:''
}
const lineageLink = new URLSearchParams(location.hash.split('?')[1] || '')
let lineageRootId = lineageLink.get('asset')
let lineageEntries = []
const lineageLayerSize = 4
const lineageOptions = newLineageOptions()
let lineageEntryError = false

function newLineageOptions() {
  return {...lineageDefaults, expandedLayers:new Map()}
}

async function loadLineageEntries() {
  try {
    const response = await fetch('/api/catalog/lineage/entries')
    if (!response.ok) throw Error()
    lineageEntries = (await response.json()).entries
    lineageEntryError = false
  } catch {
    lineageEntryError = true
  }
}

function catalogRelationships(inventory) {
  const activeEdges = liveCatalog?.lineageEdges || []
  const liveCollectors = new Set(activeEdges.filter(edge=>!edge.stale).map(edge=>edge.collector))
  return [
    ...scannedLineage.filter(edge=>!liveCollectors.has(edge.from)),
    ...activeEdges, ...lineageEntries,
    ...inventory.flatMap(asset=>[
      ...(asset.modelId ? [{from:asset.modelId,to:asset.id,label:'Powers report',kind:'data',observedAt:asset.modelObservedAt}] : []),
      ...(asset.parentId ? [{from:asset.parentId,to:asset.id,label:'Contains',kind:'contains'}] : []),
      ...(readNotes(asset).lineage || []).map(note=>({
        from:note.direction==='Upstream'?note.id:asset.id, to:note.direction==='Upstream'?asset.id:note.id,
        label:'Saved browser annotation',kind:'data'
      }))
    ])
  ]
}

function lineageWindow(options) {
  const endOfDay = day=>day ? new Date(day+'T23:59:59.999').getTime() : Infinity
  if (options.time==='Point in time') return [-Infinity,endOfDay(options.to)]
  if (options.time==='Custom range') {
    return [options.from?new Date(options.from+'T00:00').getTime():-Infinity,endOfDay(options.to)]
  }
  const days = Number(options.time)
  return days ? [Date.now()-days*86400000, Date.now()] : [-Infinity,Infinity]
}

function connectedLineage(root, inventory, options=lineageDefaults) {
  const byId = new Map(inventory.map(asset=>[asset.id,asset]))
  byId.set(root.id,root)
  const [since, until] = lineageWindow(options)
  const history = options.time==='All time'?[]:liveCatalog?.lineageHistory || []
  const relations = [...catalogRelationships(inventory),...history].filter(edge=>{
    if (!byId.has(edge.from) || !byId.has(edge.to)) return false
    const observed = Date.parse(edge.observedAt)
    if (!Number.isFinite(observed)) return true
    const first = Date.parse(edge.firstObservedAt || edge.observedAt)
    if (options.time==='Point in time' && edge.retiredAt && Date.parse(edge.retiredAt)<=until) return false
    return observed>=since && first<=until
  })
  const indexes = new Map()
  for (const edge of relations) {
    const key = JSON.stringify([edge.from,edge.to,edge.kind || 'data'])
    const existing = indexes.get(key)
    if (existing) {
      existing.evidence.push(edge)
      for (const pair of edge.columns || []) {
        if (!existing.columns.some(entry=>entry.from===pair.from && entry.to===pair.to)) existing.columns.push(pair)
      }
    } else {
      indexes.set(key,{...edge,columns:[...(edge.columns || [])],evidence:[edge]})
    }
  }
  const links = [...indexes.values()]
  const forward = new Map(), backward = new Map()
  for (const edge of links) {
    if (!forward.has(edge.from)) forward.set(edge.from,[])
    if (!backward.has(edge.to)) backward.set(edge.to,[])
    forward.get(edge.from).push(edge)
    backward.get(edge.to).push(edge)
  }
  if (!options.temporary && options.view==='Graph' && options.layer!=='Column') {
    const temporary = id=>id!==root.id && byId.get(id).temporary === true
    for (const [from, outgoing] of forward) {
      if (temporary(from)) continue
      forward.set(from,outgoing.flatMap(first=>{
        if (!temporary(first.to)) return [first]
        const shortcuts = [], queue = [{id:first.to,evidence:first.evidence}], seen = new Set([first.to])
        for (const {id,evidence} of queue) {
          for (const next of forward.get(id) || []) {
            if (seen.has(next.to) || next.to===from) continue
            seen.add(next.to)
            const proof = [...evidence,...next.evidence]
            if (temporary(next.to)) queue.push({id:next.to,evidence:proof})
            else shortcuts.push({from,to:next.to,kind:'data',label:'Through temporary assets',columns:[],evidence:proof})
          }
        }
        return shortcuts
      }))
    }
    backward.clear()
    for (const [from, edges] of forward) {
      if (temporary(from)) { forward.delete(from); continue }
      for (const edge of edges) {
        if (!backward.has(edge.to)) backward.set(edge.to,[])
        backward.get(edge.to).push(edge)
      }
    }
  }
  function walk(adjacency, endpoint, depth) {
    const distance = new Map([[root.id,0]]), edges = new Set()
    for (const [id,level] of distance) {
      if (level>=depth) continue
      for (const edge of adjacency.get(id) || []) {
        edges.add(edge)
        const next = edge[endpoint]
        if (!distance.has(next)) distance.set(next,level+1)
      }
    }
    return {distance,edges}
  }
  const upstream = walk(backward,'from',options.upstream)
  const downstream = walk(forward,'to',options.downstream)
  const levels = new Map([[root.id,0]])
  for (const [id,level] of upstream.distance) if (level) levels.set(id,-level)
  for (const [id,level] of downstream.distance) if (!levels.has(id)) levels.set(id,level)
  return {byId,levels,upstream,downstream,relations:[...new Set([...upstream.edges,...downstream.edges])]}
}

const lineageGroupFields = {
  Workspace: asset=>asset.workspace,
  'Lakehouse / Warehouse': asset=>asset.parent || (['Lakehouse','Warehouse'].includes(asset.type)?asset.name:''),
  Domain: asset=>readNotes(asset).governance?.Domains || asset.domains?.map?.(value=>value.name || value).join(', '),
  'Data product': asset=>asset.dataProducts?.map?.(value=>value.name || value).join(', ')
}

function graphPresentation(graph, options) {
  if (options.layer==='Column') return columnPresentation(graph,options)
  const buckets = new Map(), groupKey = new Map()
  const grouper = lineageGroupFields[options.layer]
  const groupNodes = new Map()
  for (const [id,level] of graph.levels) {
    const asset = graph.byId.get(id)
    const group = grouper?.(asset)
    const key = group ? JSON.stringify([options.layer,group,options.layer==='Lakehouse / Warehouse'?asset.workspace:'']) : id
    groupKey.set(id,key)
    if (!groupNodes.has(key)) {
      groupNodes.set(key,{asset,level,members:[],group})
    }
    groupNodes.get(key).members.push(asset)
  }
  for (const [key,{asset,members,group,level}] of groupNodes) {
    if (!buckets.has(level)) buckets.set(level,[])
    const profile = liveReads.get(JSON.stringify([asset.id,'profile']))
    const node = group ? {name:group,type:options.layer,members}
      : options.layer==='Observability' && profile?.columns
        ? {...asset,caption:profile.count+' profiled rows'}
        : options.layer==='Observability' && asset.registration?.status
          ? {...asset,caption:asset.registration.status} : asset
    buckets.get(level).push([key,node])
  }
  const {positions,...presentation} = visibleLineageLayers(buckets,options)
  const paths = new Map()
  for (const relation of graph.relations) {
    const from = positions.get(groupKey.get(relation.from)), to = positions.get(groupKey.get(relation.to))
    if (from===undefined || to===undefined || from===to) continue
    const key = from+':'+to
    if (!paths.has(key)) paths.set(key,{edge:[from,to],relations:[]})
    paths.get(key).relations.push(relation)
  }
  return {...presentation,paths:[...paths.values()],edges:[...paths.values()].map(row=>row.edge)}
}

function visibleLineageLayers(buckets, options) {
  const nodes = [], levels = [], layers = [], positions = new Map()
  for (const [level, entries] of [...buckets].sort(([a],[b])=>a-b)) {
    const key = options.layer+':'+level
    const shown = Math.min(entries.length,options.expandedLayers.get(key) ?? lineageLayerSize)
    layers.push({level,total:entries.length,shown})
    for (const [id,node] of entries.slice(0,shown)) {
      positions.set(id,nodes.length)
      nodes.push(node)
      levels.push(level)
    }
  }
  return {nodes,levels,layers,positions}
}

function columnTrace(graph, root, column, direction) {
  const fields = new Set([JSON.stringify([root,column])])
  const mappings = new Set()
  const backward = direction==='Upstream'
  const byField = new Map()
  const reach = backward?graph.upstream:graph.downstream
  for (const edge of reach.edges) {
    for (const pair of edge.columns) {
      const from = JSON.stringify([edge.from,pair.from]), to = JSON.stringify([edge.to,pair.to])
      const start = backward?to:from
      if (!byField.has(start)) byField.set(start,[])
      byField.get(start).push({next:backward?from:to,pair})
    }
  }
  for (const key of fields) {
    for (const {next,pair} of byField.get(key) || []) {
      fields.add(next)
      mappings.add(pair)
    }
  }
  return mappings
}

function columnPresentation(graph, options) {
  const buckets = new Map(), paths = new Map(), fields = new Set()
  const root = graph.levels.keys().next().value
  const traced = options.column ? new Set([...columnTrace(graph,root,options.column,'Upstream'),
    ...columnTrace(graph,root,options.column,'Downstream')]) : null
  function field(id, name) {
    const key = JSON.stringify([id,name])
    if (!fields.has(key)) {
      const asset = graph.byId.get(id), level = graph.levels.get(id)
      fields.add(key)
      if (!buckets.has(level)) buckets.set(level,[])
      buckets.get(level).push([key,{name,type:'Column',caption:assetName(asset),asset}])
    }
    return key
  }
  for (const relation of graph.relations) {
    for (const pair of relation.columns) {
      if (traced && !traced.has(pair)) continue
      const from = field(relation.from,pair.from), to = field(relation.to,pair.to)
      const key = JSON.stringify([from,to])
      if (!paths.has(key)) paths.set(key,{from,to,relations:[]})
      paths.get(key).relations.push(relation)
    }
  }
  const {positions,...presentation} = visibleLineageLayers(buckets,options)
  const visible = [...paths.values()].filter(path=>positions.has(path.from)&&positions.has(path.to))
    .map(path=>({...path,edge:[positions.get(path.from),positions.get(path.to)]}))
  return {...presentation,paths:visible,edges:visible.map(path=>path.edge)}
}
