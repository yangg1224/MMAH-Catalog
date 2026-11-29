// The directory and the site menu use the same destinations.
const catalogGroups = [
  { title: 'Find and register data', items: [
    { section: 'Explore', title: 'Search Fabric assets', description: 'Find tables, reports and other assets by workspace, type or column name.' },
    { url: '/register/', title: 'Register a dataset', description: 'Prepare a registration YAML file to send to SDGU before the dataset’s first ingestion into Fabric.' }
  ] },
  { title: 'Understand and manage data', items: [
    { section: 'Lineage', title: 'Trace data lineage', description: 'Follow upstream sources and see which assets a change could affect.' },
    { section: 'Observability', title: 'Monitor data quality', description: 'Review the quality snapshot and browse example tests, incidents and alerts.' },
    { section: 'Insights', title: 'View catalog insights', description: 'Explore a workspace snapshot and example measures of metadata coverage.' },
    { section: 'Governance', title: 'Manage data governance', description: 'Browse example glossary terms, classifications and review workflows.' }
  ] },
  { title: 'Geography and documentation', items: [
    { url: '/boundaries/', title: 'Explore municipal boundaries', description: 'Find Ontario municipalities and compare their boundaries with service manager areas.' },
    { section: 'Context Center', title: 'Browse the Context Center', description: 'Open the metadata wiki and browse example articles and asset guides.' }
  ] }
]
const sectionSlug = section => section.toLowerCase().replaceAll(' ', '-')
const sectionUrl = section => '/?section=' + encodeURIComponent(sectionSlug(section))
const destinationUrl = item => item.url || sectionUrl(item.section)
const destinations = catalogGroups.flatMap(group => group.items)
const requestedSection = location.hash.split('?')[0] === '#lineage'
  ? 'lineage'
  : new URLSearchParams(location.search).get('section')
const currentDestination = destinations.find(item => item.section && sectionSlug(item.section) === requestedSection)
const siteMenu = document.querySelector('#site-menu')
for (const item of [{url:'/', title:'Hub home'}, ...destinations]) {
  const link = document.createElement('a')
  link.href = destinationUrl(item)
  link.textContent = item.title
  const isCurrent = currentDestination ? item === currentDestination : link.pathname + link.search === location.pathname + location.search
  if (isCurrent) link.setAttribute('aria-current', 'page')
  siteMenu.querySelector('nav').append(link)
}
document.addEventListener('keydown', event => {
  if (event.key === 'Escape' && siteMenu.open) {
    siteMenu.open = false
    siteMenu.querySelector('summary').focus()
  }
})
document.addEventListener('click', event => {
  if (!siteMenu.contains(event.target)) siteMenu.open = false
})
