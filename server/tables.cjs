// Read SQL metadata only. The token arrives over stdin and is never printed.
const fs = require('node:fs')
let tedious
try {
  tedious = require('tedious')
} catch {
  tedious = require('../../dataset-register-fabric/node_modules/tedious')
}
const { Connection, Request, TYPES } = tedious
const { token, items, operation, asset } = JSON.parse(fs.readFileSync(0, 'utf8'))
const query = `
  SELECT t.TABLE_SCHEMA, t.TABLE_NAME, t.TABLE_TYPE, c.COLUMN_NAME,
         c.DATA_TYPE, c.IS_NULLABLE, c.ORDINAL_POSITION,
         c.CHARACTER_MAXIMUM_LENGTH, c.NUMERIC_PRECISION, c.NUMERIC_SCALE
  FROM INFORMATION_SCHEMA.TABLES AS t
  LEFT JOIN INFORMATION_SCHEMA.COLUMNS AS c
    ON t.TABLE_CATALOG = c.TABLE_CATALOG
   AND t.TABLE_SCHEMA = c.TABLE_SCHEMA
   AND t.TABLE_NAME = c.TABLE_NAME
  WHERE t.TABLE_SCHEMA NOT IN ('sys', 'INFORMATION_SCHEMA', 'queryinsights')
  ORDER BY t.TABLE_SCHEMA, t.TABLE_NAME, c.ORDINAL_POSITION
`

const identifier = value => '[' + value.replaceAll(']', ']]') + ']'
const viewDependencies = `
  SELECT DISTINCT s.name, v.name, d.referenced_database_name,
         COALESCE(d.referenced_schema_name, OBJECT_SCHEMA_NAME(d.referenced_id)),
         d.referenced_entity_name
  FROM sys.sql_expression_dependencies AS d
  JOIN sys.views AS v ON d.referencing_id = v.object_id
  JOIN sys.schemas AS s ON v.schema_id = s.schema_id
  WHERE d.referenced_server_name IS NULL AND d.referenced_class = 1
`
function readAsset(connection) {
  return new Promise((resolve, reject) => {
    if (operation === 'distinct-geography') {
      const fields = asset.columns.map(column => identifier(column.name)).join(', ')
      const table = identifier(asset.schema) + '.' + identifier(asset.name)
      const rows = []
      const request = new Request(`SELECT DISTINCT ${fields} FROM ${table}`, error => {
        if (error) reject(error)
        else resolve({rows})
      })
      request.on('row', columns => rows.push(columns.map(column => column.value)))
      connection.execSql(request)
      return
    }
    const fields = asset.columns.slice(0, 20).map(column => column.name)
    const table = identifier(asset.schema) + '.' + identifier(asset.name)
    const selection = fields.map(identifier).join(', ')
    const history = operation === 'queries'
    const statement = history
      ? `SELECT TOP (25) start_time, total_elapsed_time_ms
         FROM queryinsights.exec_requests_history
         WHERE CHARINDEX(@assetName, command) > 0
           AND CHARINDEX(N'queryinsights.exec_requests_history', command) = 0
         ORDER BY start_time DESC`
      : `SELECT TOP (${operation === 'profile' ? 100 : 10}) ${selection} FROM ${table}`
    const rows = []
    const request = new Request(statement, error => {
      if (error) return reject(error)
      if (operation === 'profile') {
        const columns = fields.map((name, index) => ({
          name, nulls: rows.filter(row=>row[index] === null).length,
          distinct: new Set(rows.map(row=>JSON.stringify(row[index])).filter(value=>value !== 'null')).size
        }))
        resolve({count:rows.length, columns})
      } else {
        resolve({
          fields: history ? ['Started (UTC)', 'Duration (ms)'] : fields,
          rows: rows.map(row=>row.map(value=>value === null ? null : String(value).slice(0, 240)))
        })
      }
    })
    if (history) request.addParameter('assetName', TYPES.NVarChar, asset.name)
    request.on('row', columns=>rows.push(columns.map(column=>column.value)))
    connection.execSql(request)
  })
}

function inspect(item) {
  return new Promise(resolve => {
    const connection = new Connection({
      server: item.host,
      authentication: { type: 'azure-active-directory-access-token', options: { token } },
      options: { database: item.name, encrypt: true, connectTimeout: 12000, requestTimeout: operation === 'distinct-geography' ? 75000 : 12000 }
    })
    const assets = new Map()
    const viewReferences = []
    let viewLineageUnavailable = false
    const finish = error => {
      connection.close()
      if (error && operation === 'distinct-geography') {
        resolve({issue: 'Fabric SQL could not read the geographic columns.', code: error.code, number: error.number})
        return
      }
      resolve(error ? { issue: `${item.workspace} / ${item.name}: SQL metadata unavailable (${error.code || 'query failed'}).` } : { assets: [...assets.values()], viewReferences, viewLineageUnavailable })
    }
    connection.on('error', finish)
    connection.connect(error => {
      if (error) return finish(error)
      if (operation) {
        readAsset(connection).then(result=>{ connection.close(); resolve(result) }, finish)
        return
      }
      const request = new Request(query, error => {
        if (error || ![...assets.values()].some(asset=>asset.type==='View')) return finish(error)
        const dependencies = new Request(viewDependencies, dependencyError => {
          viewLineageUnavailable = Boolean(dependencyError)
          finish()
        })
        dependencies.on('row', columns=>viewReferences.push(columns.map(column=>column.value)))
        connection.execSql(dependencies)
      })
      request.on('row', fields => {
        const [schema, name, type, column, dataType, nullable, position, length, precision, scale] =
          fields.map(field => field.value)
        const id = JSON.stringify([item.workspaceId, item.id, schema, name])
        if (!assets.has(id)) {
          assets.set(id, {
            id, name, schema, type: type === 'VIEW' ? 'View' : 'Table',
            workspace: item.workspace, workspaceId: item.workspaceId,
            parent: item.name, parentId: item.id, columns: []
          })
        }
        if (column) {
          assets.get(id).columns.push({
            name: column, dataType, nullable: nullable === 'YES', position, length, precision, scale
          })
        }
      })
      connection.execSql(request)
    })
  })
}

let cursor = 0
async function worker() {
  while (cursor < items.length) {
    const item = items[cursor++]
    const result = await inspect(item)
    process.stdout.write(JSON.stringify({itemId: item.id, ...result}) + '\n')
  }
}

Promise.all(Array.from({ length: 5 }, worker)).catch(error => {
  process.stderr.write(String(error.code || 'SQL metadata worker failed'))
  process.exitCode = 1
})
