'use strict';

const catalogIntake = location.pathname === '/register/';
const sdguEmail = 'yang.wu@ontario.ca';
const steps = [
  { name: 'Dataset details', caption: 'Identity and stewardship', intro: 'Identify the dataset and the people responsible for it.', guide: 'Use a stable ID', advice: 'Keep the dataset ID the same when the file layout changes. Record template changes in the schema version.', source: 'PRD §§3, 5.3 · Discussion B1' },
  { name: 'Source and load', caption: 'Arrival and key settings', intro: 'Describe where files arrive and how Fabric should load them.', guide: 'Check an incoming path', advice: 'Use a pattern that identifies this dataset. CI checks for overlaps with other registered datasets when the pull request runs.', source: 'PRD §§4.2, 5.3, 6.1 · REG-03' },
  { name: 'Schema contract', caption: 'File layout and columns', intro: 'Define the active file layout and the columns Fabric should expect.', guide: 'Document each column', advice: 'Mark columns containing personal information. The PRD’s Gold documentation gate requires English descriptions. French descriptions can be captured here as well.', source: 'PRD §§4.2, 5.3' },
  { name: 'Fabric targets', caption: 'Bronze, Silver and Gold', intro: 'Provide the configured Fabric table location for each layer.', guide: 'Confirm DEV destinations', advice: 'Use the workspace’s naming convention for each destination. The PRD leaves the choice between separate Lakehouses and schemas open.', source: 'PRD §§4.1, 5.3 · OQ-29' },
  { name: 'Review registration', caption: 'YAML for SDGU', intro: 'Review the registration, then generate the YAML file for SDGU.', guide: 'Send the file to SDGU', advice: `Attach the downloaded YAML file to an email to <a href="mailto:${sdguEmail}">${sdguEmail}</a> for review.`, source: 'Dataset registration handoff' },
];

const formatOptions = [['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV (.csv)'], ['parquet', 'Parquet (.parquet)']];
const loadOptions = [['replace_partition', 'Replace partition'], ['append', 'Append']];
const frequencies = [['on_arrival', 'On arrival'], ['daily', 'Daily'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['quarterly', 'Quarterly'], ['annually', 'Annually'], ['ad_hoc', 'Ad hoc']];
const dataTypes = [['string', 'String'], ['integer', 'Integer'], ['long', 'Long integer'], ['decimal', 'Decimal'], ['double', 'Double'], ['boolean', 'Boolean'], ['date', 'Date'], ['timestamp', 'Timestamp']];
const catalogAsset = new URLSearchParams(location.search).get('asset');
const storageKey = 'fabric-dataset-register-draft-v1' + (catalogAsset ? ':' + catalogAsset : '');
const columnNamePattern = /^[^\u0000-\u001f\u007f]+$/;

const form = document.querySelector('#registration');
const navigation = document.querySelector('#steps');
const context = document.querySelector('#context');
const announcer = document.querySelector('#announcement');
const draftStatus = document.querySelector('#draft-status');

function emptyColumn() {
  return { name: '', type: '', description_en: '', description_fr: '', personal_information: false };
}

function newDraft() {
  return {
    step: 0, example: false, columns: [],
    datasetId: '', name: '', description: '', owner: '', steward: '', classification: '', retention: '',
    provider: '', sourceLocation: '', format: 'xlsx', frequency: '', landingPattern: '', samplePath: '', loadMode: '', partitionKey: '', recordKey: '',
    schemaVersion: '', from: '', to: '', sheet: '', headerRow: '1', csvHeader: 'true', delimiter: ',',
    bronze: '', silver: '', gold: '',
  };
}

function mpdrExample() {
  return {
    ...newDraft(), example: true,
    datasetId: 'mpdr-planning', name: 'Municipal Planning Data Reporting',
    description: 'Quarterly planning application submissions from municipalities.', owner: 'Planning program team',
    steward: 'SDGU pilot steward', classification: 'Internal (example)', retention: 'Illustrative only. Confirm with the records schedule.',
    provider: 'Municipal planning authorities', sourceLocation: 'https://example.sharepoint.com/sites/MPDR/Shared%20Documents/Planning',
    frequency: 'quarterly', landingPattern: 'mpdr/planning/**/*.xlsx', samplePath: 'mpdr/planning/2026-Q3/sample-001.xlsx',
    loadMode: 'replace_partition', partitionKey: 'municipality_id, reporting_quarter', recordKey: 'municipality_id, application_id',
    schemaVersion: '1.1', sheet: 'Applications', headerRow: '3',
    bronze: 'lh_mpdr_bronze.dbo.planning', silver: 'lh_mpdr_silver.dbo.planning', gold: 'lh_mpdr_gold.dbo.planning',
    columns: [
      { ...emptyColumn(), name: 'municipality_id', type: 'string', description_en: 'Identifier of the submitting municipality.' },
      { ...emptyColumn(), name: 'reporting_quarter', type: 'string', description_en: 'Quarter covered by the submission.' },
      { ...emptyColumn(), name: 'application_id', type: 'string', description_en: 'Application identifier within a municipality.' },
      { ...emptyColumn(), name: 'received_date', type: 'date', description_en: 'Date the municipality received the application.' },
    ],
  };
}

function readDraft() {
  try {
    const saved = JSON.parse(localStorage.getItem(storageKey));
    if (saved && Number.isInteger(saved.step) && steps[saved.step] && Array.isArray(saved.columns)) {
      return { ...newDraft(), ...saved };
    }
  } catch {
    // The wizard still works if this browser blocks local storage.
  }
  return newDraft();
}

let draft = readDraft();
let openColumn = -1;
let showErrors = false;

function saveDraft() {
  try {
    localStorage.setItem(storageKey, JSON.stringify(draft));
    draftStatus.textContent = 'Draft stored in this browser';
  } catch {
    draftStatus.textContent = 'Draft storage unavailable';
  }
}

function escapeHtml(value = '') {
  const entities = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
  return String(value).replace(/[&<>"']/g, character => entities[character]);
}

function labelFor(options, value) {
  return options.find(([key]) => key === value)?.[1] ?? '';
}

function keys(value) {
  return value.split(',').map(key => key.trim()).filter(Boolean);
}

function requiredKeys(value) {
  const parsed = keys(value);
  return value.split(',').length === parsed.length && parsed.every(key => columnNamePattern.test(key)) && new Set(parsed.map(key => key.toLowerCase())).size === parsed.length;
}

function isDocumented() {
  return draft.columns.length > 0 && draft.columns.every(column => column.description_en.trim());
}

function pathMatches(pattern, path) {
  const tokens = pattern.trim().match(/\*\*\/|\*\*|\*|\?|[^*?]+/g) ?? [];
  const expression = tokens.map(token => {
    const wildcards = { '**/': '(?:.*/)?', '**': '.*', '*': '[^/]*', '?': '[^/]' };
    return Object.hasOwn(wildcards, token) ? wildcards[token] : token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }).join('');
  return new RegExp(`^${expression}$`).test(path.trim());
}

function issues(step) {
  const errors = {};
  const requireFields = fields => {
    for (const [id, label] of Object.entries(fields)) {
      if (!draft[id].trim()) errors[id] = `Enter ${label}.`;
    }
  };

  switch (step) {
    case 0:
      requireFields({ datasetId: 'a dataset ID', name: 'a dataset name', description: 'a description', owner: 'a business owner', steward: 'a data steward', classification: 'a classification', retention: 'a retention period or policy reference' });
      if (draft.datasetId && !/^[a-z][a-z0-9]*([-_][a-z0-9]+)*$/.test(draft.datasetId.trim())) {
        errors.datasetId = 'Start with a lowercase letter. Use lowercase letters, digits, hyphens or underscores.';
      }
      break;
    case 1:
      requireFields({ provider: 'a source or provider', sourceLocation: 'the SharePoint source URL', landingPattern: 'a landing path pattern', recordKey: 'the record key' });
      if (draft.sourceLocation.trim() && !/^https:\/\/[^\s/]+(?:\/[^\s]*)?$/i.test(draft.sourceLocation.trim())) errors.sourceLocation = 'Enter an HTTPS URL. Encode spaces as %20.';
      if (!labelFor(frequencies, draft.frequency)) errors.frequency = 'Select an arrival frequency.';
      if (!labelFor(formatOptions, draft.format)) errors.format = 'Select a file format.';
      if (!labelFor(loadOptions, draft.loadMode)) errors.loadMode = 'Select how to load the data.';
      if (draft.landingPattern.trim() && (draft.landingPattern.trim().startsWith('/') || /[:\\\[\]{}]/.test(draft.landingPattern))) errors.landingPattern = 'Use a relative landing path with forward slashes and *, ** or ? wildcards.';
      if (!errors.landingPattern && draft.samplePath.trim() && !pathMatches(draft.landingPattern, draft.samplePath)) errors.samplePath = 'This path does not match the pattern.';
      if (draft.loadMode === 'replace_partition' || draft.partitionKey.trim()) {
        requireFields({ partitionKey: 'the partition key' });
        if (draft.partitionKey.trim() && !requiredKeys(draft.partitionKey)) errors.partitionKey = 'Use distinct column names separated by commas.';
      }
      if (draft.recordKey.trim() && !requiredKeys(draft.recordKey)) errors.recordKey = 'Use distinct column names separated by commas.';
      break;
    case 2: {
      requireFields({ schemaVersion: 'the schema version' });
      if (draft.schemaVersion.trim() && !/^[0-9]+(?:\.[0-9]+)*$/.test(draft.schemaVersion.trim())) errors.schemaVersion = 'Use a numeric version such as 1.0 or 2.1.0.';
      if (draft.from && draft.to && draft.from > draft.to) errors.to = 'Choose a date on or after the effective start.';
      if (draft.format === 'xlsx') {
        requireFields({ sheet: 'the worksheet name' });
        if (!/^\d+$/.test(draft.headerRow) || Number(draft.headerRow) < 1 || Number(draft.headerRow) > 1048576) errors.headerRow = 'Enter a whole row number from 1 to 1,048,576.';
      }
      if (!draft.columns.length) errors.columns = 'Add at least one schema column.';
      const names = draft.columns.map(column => column.name.trim().toLowerCase());
      draft.columns.forEach((column, index) => {
        if (!columnNamePattern.test(column.name.trim())) errors[`col-${index}-name`] = 'Enter the column name from the source file.';
        else if (names.indexOf(names[index]) !== names.lastIndexOf(names[index])) errors[`col-${index}-name`] = 'Each column name must be unique.';
        if (!labelFor(dataTypes, column.type)) errors[`col-${index}-type`] = 'Select a data type.';
      });
      const columnNames = draft.columns.map(column => column.name.trim());
      const missing = [...new Set([...keys(draft.partitionKey), ...keys(draft.recordKey)])].filter(key => !columnNames.includes(key));
      if (draft.columns.length && missing.length) errors.columns = `Add the missing key columns to the schema (${missing.join(', ')}). Match the spelling and case.`;
      break;
    }
    case 3:
      requireFields({ bronze: 'a Bronze destination' });
      for (const layer of ['bronze', 'silver', 'gold']) {
        if (draft[layer].trim() && !/^[^\s.]+(?:\.[^\s.]+){2}$/.test(draft[layer].trim())) errors[layer] = 'Use a qualified table name such as lakehouse.schema.table.';
      }
      if (draft.bronze.trim() && draft.bronze.trim().toLowerCase() === draft.silver.trim().toLowerCase()) errors.silver = 'Use a different table for Silver and Bronze.';
      if (draft.gold.trim() && [draft.bronze, draft.silver].some(target => target.trim().toLowerCase() === draft.gold.trim().toLowerCase())) errors.gold = 'Use a different table for Gold.';
      break;
  }
  return errors;
}

function field(id, label, options = {}) {
  const { value = draft[id] ?? '', kind = 'text', required = true, wide = false, placeholder = '', help = '', choices = [] } = options;
  const description = `${help ? `${id}-help ` : ''}${id}-error`;
  const attrs = `id="${id}" name="${id}" aria-describedby="${description}"${required ? ' required' : ''}`;
  let element = `<input ${attrs} type="${kind}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}"${kind === 'number' ? ' min="1" step="1"' : ''}>`;
  if (kind === 'textarea') element = `<textarea ${attrs} placeholder="${escapeHtml(placeholder)}">${escapeHtml(value)}</textarea>`;
  if (kind === 'select') {
    const blank = choices.some(([key]) => key === '') ? '' : '<option value="">Select an option</option>';
    element = `<select ${attrs}>${blank}${choices.map(([key, title]) => `<option value="${escapeHtml(key)}"${key === value ? ' selected' : ''}>${escapeHtml(title)}</option>`).join('')}</select>`;
  }
  const mark = required ? '<span class="required" aria-hidden="true">*</span>' : '<span class="optional">Optional</span>';
  return `<div class="field${wide ? ' wide' : ''}"><label for="${id}">${label}${mark}</label>${element}${help ? `<p id="${id}-help" class="help">${help}</p>` : ''}<p class="error" data-error="${id}" id="${id}-error" hidden></p></div>`;
}

function details() {
  return `<div class="fields">
    ${field('name', 'Dataset name', { placeholder: 'Municipal Planning Data Reporting', wide: true })}
    ${field('datasetId', 'Dataset ID', { placeholder: 'mpdr-planning', help: 'Use a stable ID. Keep versions in the schema contract.' })}
    ${field('classification', 'Classification', { placeholder: 'Enter your ministry classification', help: 'Use the classification agreed with your data steward.' })}
    ${field('description', 'Dataset description', { kind: 'textarea', wide: true, placeholder: 'What does the dataset contain and what is it used for?' })}
    ${field('owner', 'Business owner', { placeholder: 'Program area or owner' })}
    ${field('steward', 'Data steward', { placeholder: 'Person or team responsible' })}
    ${field('retention', 'Retention period or policy', { wide: true, placeholder: 'e.g. 7 years or a records schedule reference' })}
  </div>`;
}

function sourceAndLoad() {
  return `<div class="fields">
    ${field('provider', 'Source or provider', { placeholder: 'Municipal planning authorities' })}
    ${field('frequency', 'Arrival frequency', { kind: 'select', choices: frequencies })}
    ${field('sourceLocation', 'SharePoint source URL', { kind: 'url', wide: true, placeholder: 'https://tenant.sharepoint.com/sites/program/…' })}
    ${field('format', 'File format', { kind: 'select', choices: formatOptions })}
    ${field('loadMode', 'Load mode', { kind: 'select', choices: loadOptions })}
    ${field('landingPattern', 'Landing path pattern', { wide: true, placeholder: 'mpdr/planning/**/*.xlsx', help: '* matches within a folder. ** can match across folders.' })}
    ${field('samplePath', 'Sample landing path', { wide: true, required: false, placeholder: 'mpdr/planning/2026-Q3/submission.xlsx' })}
  </div><p class="match" id="pattern-result" aria-live="polite" hidden></p>
  <section class="fieldset" aria-labelledby="keys-heading"><h3 id="keys-heading">Key definitions</h3><p>Use exact schema column names. Separate multiple names with commas.</p><div class="fields">
    ${field('recordKey', 'Record key', { placeholder: 'municipality_id, application_id', help: 'Identifies a record within this dataset.' })}
    ${draft.loadMode ? field('partitionKey', 'Partition key', { required: draft.loadMode === 'replace_partition', placeholder: 'municipality_id, reporting_quarter', help: draft.loadMode === 'replace_partition' ? 'Identifies which slice an incoming file replaces.' : 'Provide it if appended data is grouped into partitions.' }) : ''}
  </div></section>`;
}

function columnEditor(column, index) {
  const expanded = openColumn === index;
  const prefix = `col-${index}`;
  const title = column.name.trim() || `Column ${index + 1}`;
  return `<section class="column">
    <div class="column-head"><button type="button" class="column-toggle" data-action="toggle-column" data-index="${index}" aria-expanded="${expanded}" aria-controls="${prefix}-body"><span aria-hidden="true">${expanded ? '▾' : '▸'}</span><span class="name" id="${prefix}-title">${escapeHtml(title)}</span><span class="column-type" id="${prefix}-label">${escapeHtml(labelFor(dataTypes, column.type))}</span></button>
    <button type="button" class="column-remove" data-action="remove-column" data-index="${index}" aria-label="Remove column ${index + 1}">Remove</button></div>
    <div class="column-body fields" id="${prefix}-body"${expanded ? '' : ' hidden'}>
      ${field(`${prefix}-name`, 'Column name', { value: column.name, placeholder: 'municipality_id' })}
      ${field(`${prefix}-type`, 'Data type', { value: column.type, kind: 'select', choices: dataTypes })}
      ${field(`${prefix}-description_en`, 'English description', { value: column.description_en, kind: 'textarea', required: false, placeholder: 'What does the field mean?' })}
      ${field(`${prefix}-description_fr`, 'French description', { value: column.description_fr, kind: 'textarea', required: false, placeholder: 'Que signifie ce champ?' })}
      <label class="check wide"><input type="checkbox" name="${prefix}-personal_information" ${column.personal_information ? 'checked' : ''}> Contains personal information</label>
    </div>
  </section>`;
}

function schema() {
  let layout = '';
  if (draft.format === 'xlsx') {
    layout = field('sheet', 'Worksheet name', { placeholder: 'Applications' }) + field('headerRow', 'Header row', { kind: 'number', help: 'The first worksheet row is row 1.' });
  } else if (draft.format === 'csv') {
    layout = field('delimiter', 'Delimiter', { kind: 'select', choices: [[',', 'Comma'], [';', 'Semicolon'], ['\t', 'Tab'], ['|', 'Pipe']] }) + field('csvHeader', 'First row contains headers', { kind: 'select', choices: [['true', 'Yes'], ['false', 'No']] });
  }
  return `<div class="fields">
    ${field('schemaVersion', 'Active schema version', { wide: true, placeholder: '1.1' })}
    ${field('from', 'Effective from', { kind: 'date', required: false })}
    ${field('to', 'Effective until', { kind: 'date', required: false })}
    ${layout}
  </div>
  <div class="schema-title"><div><h3>Columns</h3><p id="documentation">${documentationNote()}</p></div><button id="add-column" type="button" class="button secondary" data-action="add-column">Add column</button></div>
  <p class="error" data-error="columns" id="columns-error" hidden></p>
  <div class="column-list">${draft.columns.map(columnEditor).join('')}</div>`;
}

function documentationNote() {
  if (!draft.columns.length) return 'List the columns in source order.';
  const described = draft.columns.filter(column => column.description_en.trim()).length;
  return `${described} of ${draft.columns.length} columns have English descriptions.`;
}

function targets() {
  return `<div class="fields">
    ${field('bronze', 'Bronze table', { wide: true, placeholder: 'lh_program_bronze.dbo.dataset', help: 'Destination for the raw load.' })}
    ${field('silver', 'Silver table (if planned)', { required: false, wide: true, placeholder: 'lh_program_silver.dbo.dataset', help: 'Destination for cleaned data.' })}
    ${field('gold', 'Gold table (if planned)', { required: false, wide: true, placeholder: 'lh_program_gold.dbo.dataset', help: 'Destination for published data.' })}
  </div>`;
}

function buildManifest() {
  const recordKey = keys(draft.recordKey);
  const schema = {
    version: draft.schemaVersion.trim(),
    status: 'active',
    ...(draft.from && { effective_from: draft.from }),
    ...(draft.to && { effective_to: draft.to }),
    ...(draft.format === 'xlsx' && { sheet_name: draft.sheet.trim(), header_row: Number(draft.headerRow) }),
    ...(draft.format === 'csv' && { delimiter: draft.delimiter, has_header: draft.csvHeader === 'true' }),
  };
  return {
    manifest_version: 1,
    dataset_config: {
      dataset_id: draft.datasetId.trim(), name: draft.name.trim(), description: draft.description.trim(), owner: draft.owner.trim(), steward: draft.steward.trim(),
      classification: draft.classification.trim(), retention: draft.retention.trim(), documented: isDocumented(),
      source_type: 'sharepoint', source_provider: draft.provider.trim(), endpoint_location: draft.sourceLocation.trim(), schedule: draft.frequency,
      file_format: draft.format, landing_path_pattern: draft.landingPattern.trim(), load_mode: draft.loadMode,
      record_key: recordKey, partition_key: keys(draft.partitionKey),
      layer_locations: { bronze: draft.bronze.trim(), silver: draft.silver.trim(), gold: draft.gold.trim() },
      active_schema_version: schema.version,
    },
    schema_contract: schema,
    dataset_columns: draft.columns.map(column => ({
      name: column.name.trim(), type: column.type, is_key: recordKey.includes(column.name.trim()),
      personal_information: column.personal_information, description_en: column.description_en.trim(), description_fr: column.description_fr.trim(),
    })),
  };
}

function yamlScalar(value) {
  // YAML double-quoted scalars accept JSON escapes. Escape YAML's extra line separators too.
  return JSON.stringify(value).replace(/[\u007f-\u009f\u2028\u2029\ufeff]/g, char => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function yaml(value, level = 0) {
  const indent = '  '.repeat(level);
  const entries = Array.isArray(value) ? value.map(item => ['-', item]) : Object.entries(value).map(([key, item]) => [`${key}:`, item]);
  return entries.map(([label, item]) => {
    if (Array.isArray(item) && item.length === 0) return `${indent}${label} []\n`;
    if (typeof item === 'object' && item !== null) {
      const children = yaml(item, level + 1);
      if (label === '-') return `${indent}- ${children.slice(indent.length + 2)}`;
      return `${indent}${label}\n${children}`;
    }
    return `${indent}${label} ${yamlScalar(item)}\n`;
  }).join('');
}

function manifestText() {
  return yaml(buildManifest());
}

function reviewSection(index, values) {
  return `<section class="review-section"><div class="review-heading"><h3>${steps[index].name}</h3><button type="button" class="text-button" data-action="edit" data-index="${index}" aria-label="Edit ${steps[index].name.toLowerCase()}">Edit</button></div><dl>${values.map(([label, value]) => `<dt>${label}</dt><dd>${escapeHtml(value)}</dd>`).join('')}</dl></section>`;
}

function review() {
  return `
    ${isDocumented() ? '' : '<p class="callout warning">Some columns lack English descriptions. The registration can be exported, but the PRD’s documentation gate holds Gold publication.</p>'}
    ${reviewSection(0, [['Dataset', draft.name], ['Dataset ID', draft.datasetId], ['Business owner', draft.owner], ['Data steward', draft.steward], ['Classification', draft.classification]])}
    ${reviewSection(1, [['Format', labelFor(formatOptions, draft.format)], ['Landing pattern', draft.landingPattern], ['Load mode', labelFor(loadOptions, draft.loadMode)], ['Record key', draft.recordKey], ['Partition key', draft.partitionKey || 'None']])}
    ${reviewSection(2, [['Schema version', draft.schemaVersion], ['Columns', draft.columns.length], ['Documentation complete', isDocumented() ? 'Yes' : 'No']])}
    ${reviewSection(3, [['Bronze', draft.bronze], ['Silver', draft.silver], ['Gold', draft.gold]])}
    ${catalogIntake ? '<div class="callout"><button type="button" class="button secondary" data-action="submit-intake">Save a copy to the local review inbox</button><p role="status" id="intake-status"></p></div>' : ''}
    <div class="yaml-head"><h3>${escapeHtml(draft.datasetId.trim())}.yaml</h3><button type="button" class="button secondary" data-action="copy">Copy YAML</button></div>
    <pre tabindex="0" aria-label="YAML preview" id="yaml-preview"><code>${escapeHtml(manifestText())}</code></pre>`;
}

const panels = [details, sourceAndLoad, schema, targets, review];

function firstInvalidStep() {
  return steps.findIndex((_, index) => index < 4 && Object.keys(issues(index)).length);
}

function renderNavigation() {
  const firstInvalid = firstInvalidStep();
  navigation.innerHTML = steps.map((step, index) => {
    const current = index === draft.step;
    const done = index < draft.step && !Object.keys(issues(index)).length;
    const unavailable = firstInvalid !== -1 && index > firstInvalid;
    return `<li><button type="button" class="step-button${done ? ' is-complete' : ''}" data-step="${index}"${current ? ' aria-current="step"' : ''}${unavailable ? ' disabled' : ''}><span class="step-number" aria-hidden="true">${done ? '✓' : index + 1}</span><span><span class="step-label">${step.name}</span><span class="step-caption">${step.caption}</span></span></button></li>`;
  }).join('');
}

function renderContext() {
  const step = steps[draft.step];
  const summary = [['Dataset', draft.name.trim()], ['Schema', draft.schemaVersion.trim()], ['Load mode', labelFor(loadOptions, draft.loadMode)]];
  context.innerHTML = `<section class="context-card"><h2>${step.guide}</h2><p>${step.advice}</p><div class="context-source">${step.source}</div></section><section class="context-card context-summary"><h2>Registration summary</h2><dl>${summary.map(([name, value]) => `<div><dt>${name}</dt><dd>${escapeHtml(value || 'Pending')}</dd></div>`).join('')}</dl></section>`;
}

function renderPatternResult() {
  const result = document.querySelector('#pattern-result');
  if (!result) return;
  const visible = Boolean(draft.samplePath.trim() && draft.landingPattern.trim());
  result.hidden = !visible;
  if (visible) {
    const matches = pathMatches(draft.landingPattern, draft.samplePath);
    result.classList.toggle('bad', !matches);
    result.textContent = showErrors && !matches ? '' : matches ? 'Sample path matches the landing pattern.' : 'Sample path does not match the landing pattern.';
  }
}

function renderErrors() {
  const errors = showErrors ? issues(draft.step) : {};
  for (const target of form.querySelectorAll('[data-error]')) {
    const key = target.dataset.error;
    target.hidden = !errors[key];
    target.textContent = errors[key] ?? '';
    const input = form.elements.namedItem(key);
    if (errors[key]) input?.setAttribute('aria-invalid', 'true');
    else input?.removeAttribute('aria-invalid');
  }
  renderPatternResult();
  return errors;
}

function render() {
  const step = steps[draft.step];
  const final = draft.step === steps.length - 1;
  renderNavigation();
  renderContext();
  form.innerHTML = `<div class="form-body"><header class="panel-heading"><h2 id="panel-title" tabindex="-1">${step.name}</h2><p>${step.intro}</p></header>
    ${draft.example ? '<p class="callout">Illustrative MPDR sample. Replace example values before submitting a real registration.</p>' : ''}
    ${panels[draft.step]()}
  </div><footer class="form-footer">
    ${draft.step ? '<button class="button secondary" type="button" data-action="back">Back</button>' : ''}
    <div class="actions"><button class="button primary" type="submit">${final ? 'Generate and download YAML' : draft.step === 3 ? 'Review registration' : 'Continue'}</button></div>
  </footer>
  ${final ? `<section id="yaml-handoff" class="callout yaml-handoff" aria-labelledby="handoff-heading" hidden>
    <h3 id="handoff-heading" tabindex="-1">Next step: email your YAML file to SDGU</h3>
    <p>Attach <strong>${escapeHtml(draft.datasetId.trim())}.yaml</strong> to an email to <a href="mailto:${sdguEmail}">${sdguEmail}</a> and send it to SDGU for review.</p>
  </section>` : ''}`;
  renderErrors();
}

function goTo(index) {
  draft.step = index;
  showErrors = false;
  saveDraft();
  render();
  document.querySelector('#panel-title').focus();
}

function announce(message) {
  announcer.textContent = message;
}

function checkStep() {
  const errors = issues(draft.step);
  const first = Object.keys(errors)[0];
  if (!first) return true;
  showErrors = true;
  const columnMatch = /^col-(\d+)-/.exec(first);
  if (columnMatch) openColumn = Number(columnMatch[1]);
  render();
  const target = first === 'columns' ? document.querySelector('#add-column') : form.elements.namedItem(first);
  target?.focus();
  announce(errors[first]);
  return false;
}

function download() {
  const filename = `${draft.datasetId.trim()}.yaml`;
  const file = new Blob([manifestText()], { type: 'application/yaml;charset=utf-8' });
  const url = URL.createObjectURL(file);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  const button = form.querySelector('[type="submit"]');
  button.textContent = 'Download YAML again';
  form.querySelector('#yaml-handoff').hidden = false;
  form.querySelector('#handoff-heading').focus();
  announce(`YAML file generated: ${filename}. Email it to SDGU at ${sdguEmail}.`);
}

async function submitIntake(button) {
  const invalid = firstInvalidStep();
  if (invalid !== -1) { goTo(invalid); checkStep(); return; }
  const status = form.querySelector('#intake-status');
  button.disabled = true;
  try {
    const response = await fetch('/api/registration/requests', {
      method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(buildManifest())
    });
    const record = await response.json();
    if (!response.ok || record.error) throw Error(record.error || 'Submission failed.');
    status.textContent = 'Pending review · Reference ' + record.reference + '. This request is saved in the local catalog.';
  } catch (error) {
    status.textContent = error.message;
    button.disabled = false;
  }
}

async function copy(button) {
  try {
    await navigator.clipboard.writeText(manifestText());
    button.textContent = 'Copied';
    announce('YAML copied to clipboard.');
  } catch {
    const preview = document.querySelector('#yaml-preview');
    const selection = window.getSelection();
    const range = document.createRange();
    range.selectNodeContents(preview);
    selection.removeAllRanges();
    selection.addRange(range);
    preview.focus();
    button.textContent = 'YAML selected';
    announce('YAML selected. Use your keyboard to copy it.');
  }
}

form.addEventListener('input', event => {
  const { name, type, value, checked } = event.target;
  const columnMatch = /^col-(\d+)-(\w+)$/.exec(name);
  if (columnMatch) {
    const [, index, key] = columnMatch;
    const column = draft.columns[index];
    column[key] = type === 'checkbox' ? checked : value;
    document.querySelector(`#col-${index}-title`).textContent = column.name.trim() || `Column ${Number(index) + 1}`;
    document.querySelector(`#col-${index}-label`).textContent = labelFor(dataTypes, column.type);
    document.querySelector('#documentation').textContent = documentationNote();
  } else if (Object.hasOwn(draft, name)) {
    draft[name] = value;
  } else {
    return;
  }
  saveDraft();
  if (name === 'loadMode') {
    render();
    form.elements.namedItem('loadMode').focus();
    return;
  }
  renderErrors();
  renderNavigation();
  if (name === 'name' || name === 'schemaVersion') renderContext();
});

form.addEventListener('submit', event => {
  event.preventDefault();
  if (draft.step < 4) {
    if (checkStep()) goTo(draft.step + 1);
  } else {
    const invalid = firstInvalidStep();
    if (invalid === -1) download();
    else {
      goTo(invalid);
      checkStep();
    }
  }
});

form.addEventListener('click', event => {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const index = Number(button.dataset.index);
  switch (button.dataset.action) {
    case 'back': goTo(draft.step - 1); break;
    case 'edit': goTo(index); break;
    case 'submit-intake':
      submitIntake(button);
      break;
    case 'copy': copy(button); break;
    case 'add-column':
      draft.columns.push(emptyColumn());
      openColumn = draft.columns.length - 1;
      saveDraft();
      render();
      form.elements.namedItem(`col-${openColumn}-name`).focus();
      break;
    case 'toggle-column':
      openColumn = index === openColumn ? -1 : index;
      render();
      form.querySelector(`[data-action="toggle-column"][data-index="${index}"]`).focus();
      break;
    case 'remove-column':
      if (Object.values(draft.columns[index]).some(Boolean) && !window.confirm('Remove this column from the schema?')) break;
      draft.columns.splice(index, 1);
      if (openColumn === index) openColumn = -1;
      else if (openColumn > index) openColumn -= 1;
      saveDraft();
      render();
      document.querySelector('#add-column').focus();
      announce('Column removed.');
      break;
  }
});

navigation.addEventListener('click', event => {
  const button = event.target.closest('[data-step]');
  if (button && !button.disabled) goTo(Number(button.dataset.step));
});

function replaceDraft(makeDraft, message) {
  const { step, ...content } = draft;
  const { step: emptyStep, ...emptyContent } = newDraft();
  if (JSON.stringify(content) !== JSON.stringify(emptyContent) && !window.confirm(message)) return;
  draft = makeDraft();
  openColumn = -1;
  goTo(0);
}

document.querySelector('#example').addEventListener('click', () => replaceDraft(mpdrExample, 'Replace the current draft with the illustrative MPDR example?'));
document.querySelector('#reset').addEventListener('click', () => replaceDraft(newDraft, 'Clear the current draft and start over?'));

const invalid = firstInvalidStep();
if (invalid !== -1 && draft.step > invalid) draft.step = invalid;
if (draft.step || draft.example) saveDraft();
render();

async function prefillGoldTarget() {
  if (!catalogAsset || draft.gold) return;
  try {
    const response = await fetch('/api/catalog/asset?' + new URLSearchParams({id: catalogAsset}));
    if (!response.ok) throw Error();
    const asset = await response.json();
    if (!asset.registration) throw Error();
    const types = {varchar:'string',nvarchar:'string',char:'string',int:'integer',bigint:'long',bit:'boolean',
      datetime2:'timestamp',float:'double',numeric:'decimal'};
    draft.name ||= asset.name;
    draft.gold = [asset.parent,asset.schema,asset.name].join('.');
    draft.columns = (asset.columns || []).map(c=>({...emptyColumn(),name:c.name,
      type:types[c.dataType] || (dataTypes.some(([key])=>key===c.dataType) ? c.dataType : '')}));
    saveDraft();
    render();
  } catch {
    announce('The catalog target could not be loaded. Confirm the Gold destination before export.');
  }
}
prefillGoldTarget();
