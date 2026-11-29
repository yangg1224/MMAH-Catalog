'use strict';

const showMunicipalCoverage = (() => {
  const panel = document.getElementById('municipal-coverage');
  let request;
  let selection = 0;

  function element(tag, text) {
    const node = document.createElement(tag);
    node.textContent = text;
    return node;
  }

  return async function show(entry, selectionPanel) {
    const version = ++selection;
    selectionPanel.querySelector('.coverage-shortcut')?.remove();
    panel.hidden = true;
    const id = entry?.feature.properties.id;
    if (id !== '20002' || entry.tier !== 'single') return;
    try {
      if (!request) {
        request = fetch('/hub/municipal-coverage.json', {cache: 'no-cache'})
          .then(response => {
            if (!response.ok) throw new Error('Coverage unavailable');
            return response.json();
          }).catch(error => { request = undefined; throw error; });
      }
      const snapshot = await request;
      if (version !== selection || !snapshot.places[id]) return;
      const heading = element('h2', 'Datasets for ' + entry.shortName);
      panel.replaceChildren(heading);
      for (const record of snapshot.datasets) {
        if (record.matches[id]) {
          const article = element('article', '');
          const link = element('a', record.dataset);
          link.href = '/?' + new URLSearchParams({section: 'explore', asset: record.assetId});
          article.append(link, element('p', record.lakehouse + ' · ' + record.matches[id]),
            element('p', 'This table contains records with Toronto’s municipal ID.'),
            element('small', 'Last verified ' + record.checkedAt.slice(0, 10)));
          panel.append(article);
        } else if (record.status === 'current') {
          panel.append(element('p', 'The latest check found no Toronto records in ' + record.dataset + '.'));
        }
        if (record.status !== 'current') {
          panel.append(element('small', record.failureReason || 'The latest coverage check could not finish.'));
        }
      }
    } catch {
      if (version !== selection) return;
      panel.replaceChildren(element('h2', 'Municipal datasets'), element('p', 'Coverage could not be loaded.'));
    }
    panel.hidden = false;
    const shortcut = element('a', 'View municipal datasets');
    shortcut.className = 'coverage-shortcut';
    shortcut.href = '#municipal-coverage';
    selectionPanel.append(shortcut);
  };
})();
