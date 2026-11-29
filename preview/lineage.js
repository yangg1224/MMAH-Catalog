function lineageLayerControls(layers, unit) {
  return `<ul class="lineage-layers" aria-label="Graph layers">${layers.map(({level,total,shown})=>{
    const hops = Math.abs(level)
    const label = level===0 ? 'Selected asset' : `${hops} ${hops===1?'hop':'hops'} ${level<0?'upstream':'downstream'}`
    const more = Math.min(lineageLayerSize,total-shown)
    const count = shown===total ? total : `${shown} of ${total}`
    return `<li class="lineage-layer" data-depth="${level}">
      <button type="button" class="asset-link" data-focus-layer="${level}" aria-label="Focus on ${label.toLowerCase()}">${label}</button>
      <small>${count} ${unit}${total===1?'':'s'}</small>
      ${more||shown>lineageLayerSize?`<div class="lineage-layer-actions">
        ${more?`<button type="button" class="asset-link" data-layer-more="${level}" aria-label="Show ${more} more ${unit}${more===1?'':'s'} in ${label.toLowerCase()}">Show ${more} more</button>`:''}
        ${shown>lineageLayerSize?`<button type="button" class="asset-link" data-layer-less="${level}" aria-label="Show fewer ${unit}s in ${label.toLowerCase()}">Show fewer</button>`:''}
      </div>`:''}
    </li>`
  }).join('')}</ul>`
}

function lineageCanvas(graph, activityFlow = false) {
  const labels = graph ? graph.nodes.map(asset=>[assetType(asset.type),assetName(asset)]) : [assets[2], assets[1], assets[0]]
  const edges = graph?.edges || [[0,1],[1,2]]

  return `<div class="lineage-toolbar">
    <small>${activityFlow ? 'Arrows point from prerequisite to dependent activity' : 'Arrows point from source to destination'}</small>
    <button class="action" data-camera="out" aria-label="Zoom out">−</button>
    <output aria-label="Zoom level"></output>
    <button class="action" data-camera="in" aria-label="Zoom in">+</button>
    <button class="action" data-camera="fit">Fit view</button>
    <button class="action" data-camera="reset">Reset layout</button>
    <button class="action" data-camera="map" aria-pressed="false">Overview map</button>
  </div>
  ${graph?.layers?lineageLayerControls(graph.layers,graph.unit):''}
  <div class="lineage-surface" data-edges="${edges.map(edge=>edge.join(':')).join(',')}" aria-label="${activityFlow ? 'Pipeline activity canvas' : 'Interactive asset lineage'}">
    <canvas aria-hidden="true"></canvas>
    <canvas class="lineage-minimap" width="170" height="94" aria-hidden="true" hidden></canvas>
    ${labels.map(([type,name],index) => `<button class="node lineage-node" data-asset="${index}" data-level="${graph?.levels?.[index] ?? index}" ${!activityFlow && graph?.levels?.[index]===0 && graph.showRoot!==false ? 'data-root="true"' : ''}>
      <small>${escapeHTML(graph?.nodes[index]?.caption || type)}${graph?.nodes[index]?.members ? ' · '+graph.nodes[index].members.length+' assets' : ''}</small><b>${escapeHTML(name)}</b>
    </button>`).join('')}
  </div><small class="lineage-help">Drag a card to move it, drag the background to pan, or select a card to open its details.</small>`
}

function bindLineageCanvas(onSelect = index => openAsset([2,1,0][index],'Overview'), host=main, onEdge) {
  const surface = host.querySelector('.lineage-surface')
  if (!surface) return
  const toolbar = host.querySelector('.lineage-toolbar')
  const canvas = surface.querySelector('canvas')
  const overview = surface.querySelector('.lineage-minimap')
  const ctx = canvas.getContext('2d')
  const cards = [...surface.querySelectorAll('[data-asset]')]
  const width = 226
  const height = 84
  const edges = surface.dataset.edges ? surface.dataset.edges.split(',').map(edge=>edge.split(':').map(Number)) : []
  function defaults() {
    const rows = new Map()
    return cards.map(card=>{
      const level=Number(card.dataset.level), row=rows.get(level) || 0
      rows.set(level,row+1)
      return {x:level*300,y:row*112}
    })
  }
  let nodes = defaults()
  let camera = {x:0,y:0,zoom:1}
  let gesture = null
  let suppressClick = false
  let highlight = -1
  let hitAreas = []

  function bounds(visible = nodes) {
    const left = Math.min(...visible.map(n=>n.x))
    const top = Math.min(...visible.map(n=>n.y))
    return {left,top,width:Math.max(...visible.map(n=>n.x))+width-left,
      height:Math.max(...visible.map(n=>n.y))+height-top}
  }

  function drawOverview() {
    if (overview.hidden) return
    const map = overview.getContext('2d')
    const extent = bounds()
    const scale = Math.min((overview.width-16)/extent.width,(overview.height-16)/extent.height)
    map.clearRect(0,0,overview.width,overview.height)
    map.fillStyle = '#49775f'
    for (const node of nodes) {
      map.fillRect(8+(node.x-extent.left)*scale,8+(node.y-extent.top)*scale,width*scale,height*scale)
    }
    map.strokeStyle = '#0b4d86'
    map.strokeRect(8+(-camera.x/camera.zoom-extent.left)*scale,8+(-camera.y/camera.zoom-extent.top)*scale,
      surface.clientWidth/camera.zoom*scale,surface.clientHeight/camera.zoom*scale)
  }

  function draw() {
    const ratio = window.devicePixelRatio || 1
    const w = surface.clientWidth
    const h = surface.clientHeight
    const {x,y,zoom} = camera
    canvas.width = Math.round(w * ratio)
    canvas.height = Math.round(h * ratio)
    canvas.style.width = w + 'px'
    canvas.style.height = h + 'px'
    ctx.setTransform(zoom * ratio, 0, 0, zoom * ratio, x * ratio, y * ratio)
    ctx.strokeStyle = ctx.fillStyle = '#608975'
    ctx.lineWidth = 2 / zoom
    nodes.forEach((node, index) => {
      cards[index].style.transform = `translate(${x + node.x*zoom}px,${y + node.y*zoom}px) scale(${zoom})`
    })
    hitAreas = edges.map(([source,target])=>{
      const node = nodes[source], next = nodes[target]
      const fromX = node.x + width, fromY = node.y + height/2
      const toX = next.x, toY = next.y + height/2
      const bend = Math.max(35, Math.abs(toX-fromX)*0.45)
      const path = new Path2D()
      path.moveTo(fromX,fromY)
      path.bezierCurveTo(fromX+bend,fromY,toX-bend,toY,toX,toY)
      ctx.strokeStyle = ctx.fillStyle = [source,target].includes(highlight) ? '#064d85' : '#608975'
      ctx.lineWidth = ([source,target].includes(highlight) ? 3 : 2) / zoom
      ctx.stroke(path)
      ctx.beginPath()
      ctx.moveTo(toX,toY)
      ctx.lineTo(toX-9,toY-5)
      ctx.lineTo(toX-9,toY+5)
      ctx.fill()
      return path
    })
    toolbar.querySelector('output').textContent = Math.round(zoom * 100) + '%'
    drawOverview()
  }

  function fit() {
    const {left,top,width:graphWidth,height:graphHeight} = bounds()
    const zoom = Math.max(.08,Math.min(1,(surface.clientWidth-36)/graphWidth,(surface.clientHeight-36)/graphHeight))
    camera = {zoom,x:(surface.clientWidth-graphWidth*zoom)/2-left*zoom,y:(surface.clientHeight-graphHeight*zoom)/2-top*zoom}
    draw()
  }

  function focusLayer(level) {
    const {left,top,width:layerWidth,height:layerHeight} = bounds(nodes.filter((_,index)=>cards[index].dataset.level===level))
    const zoom = Math.max(.65,Math.min(1,(surface.clientWidth-36)/layerWidth,(surface.clientHeight-36)/layerHeight))
    camera = {
      zoom,
      x:(surface.clientWidth-layerWidth*zoom)/2-left*zoom,
      y:Math.max(18,(surface.clientHeight-layerHeight*zoom)/2)-top*zoom
    }
    draw()
  }

  function zoomBy(factor) {
    const previous = camera.zoom
    camera.zoom = Math.max(0.2, Math.min(2.5, previous*factor))
    const scale = camera.zoom / previous
    const centerX = surface.clientWidth/2, centerY = surface.clientHeight/2
    camera.x = centerX + (camera.x-centerX)*scale
    camera.y = centerY + (camera.y-centerY)*scale
    draw()
  }

  const commands = {in:()=>zoomBy(1.2),out:()=>zoomBy(1/1.2),fit,reset:()=>{nodes=defaults();fit()},
    map:()=>{overview.hidden=!overview.hidden;toolbar.querySelector('[data-camera=map]').setAttribute('aria-pressed',String(!overview.hidden));drawOverview()}}
  toolbar.onclick = event => commands[event.target.dataset.camera]?.()
  host.querySelectorAll('[data-focus-layer]').forEach(button=>button.onclick=()=>focusLayer(button.dataset.focusLayer))
  surface.onpointerdown = event => {
    if (!event.isPrimary || event.button !== 0) return
    const card = event.target.closest('[data-asset]')
    const target = card || surface
    gesture = {id:event.pointerId,target,node:nodes[cards.indexOf(card)],x:event.clientX,y:event.clientY,moved:false}
    suppressClick = false
    target.setPointerCapture(event.pointerId)
  }
  surface.onpointermove = event => {
    if (!gesture || event.pointerId !== gesture.id) return
    const dx = event.clientX-gesture.x, dy = event.clientY-gesture.y
    if (!gesture.moved && Math.hypot(dx,dy)<5) return
    gesture.moved = suppressClick = true
    surface.dataset.dragging = ''
    gesture.x = event.clientX
    gesture.y = event.clientY
    if (gesture.node) {
      gesture.node.x += dx/camera.zoom
      gesture.node.y += dy/camera.zoom
    } else {
      camera.x += dx
      camera.y += dy
    }
    draw()
  }
  surface.onlostpointercapture = event => {
    if (event.pointerId !== gesture?.id) return
    gesture = null
    delete surface.dataset.dragging
  }
  surface.onclick = event => {
    const card = event.target.closest('[data-asset]')
    if (card && (!suppressClick || event.detail===0)) onSelect(Number(card.dataset.asset))
    if (!card && !suppressClick && onEdge) {
      const rect = canvas.getBoundingClientRect()
      const ratio = window.devicePixelRatio || 1
      ctx.save()
      ctx.lineWidth=14/camera.zoom
      const index=hitAreas.findIndex(path=>ctx.isPointInStroke(path,(event.clientX-rect.left)*ratio,(event.clientY-rect.top)*ratio))
      ctx.restore()
      if (index>=0) onEdge(...edges[index])
    }
    suppressClick = false
  }
  surface.onpointerover = event => {
    if (gesture) return
    const card = event.target.closest('[data-asset]')
    const next = cards.indexOf(card)
    if (next!==highlight) {highlight=next;draw()}
  }
  surface.onpointerleave = ()=>{if (highlight!==-1) {highlight=-1;draw()}}
  surface.onwheel=event=>{
    if (!event.ctrlKey && !event.metaKey) return
    event.preventDefault()
    zoomBy(event.deltaY<0?1.1:1/1.1)
  }
  const resize = new ResizeObserver(draw)
  resize.observe(surface)
  fit()
  return () => resize.disconnect()
}
