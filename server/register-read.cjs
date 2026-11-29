// Read a single published release through the metadata lakehouse SQL endpoint.
const fs = require('node:fs')
let driver
try { driver=require('tedious') } catch { driver=require('../../dataset-register-fabric/node_modules/tedious') }
const {Connection,Request,TYPES}=driver
const config=JSON.parse(fs.readFileSync(0,'utf8'))
const db=new Connection({server:config.host,authentication:{type:'azure-active-directory-access-token',options:{token:config.token}},
  options:{database:config.database,encrypt:true,requestTimeout:30000}})
function query(sql,release) {
  return new Promise((resolve,reject)=>{
    const rows=[]
    const request=new Request(sql,error=>error?reject(error):resolve(rows))
    if(release) request.addParameter('release',TYPES.NVarChar,release)
    request.on('row',cols=>rows.push(Object.fromEntries(cols.map(c=>[c.metadata.colName,c.value]))))
    db.execSql(request)
  })
}
db.connect(async error=>{
  try {
    if(error) throw error
    const [current]=await query('SELECT * FROM dbo.dataset_register_current')
    if(!current?.release_id) throw Error('No published release')
    const result={}
    for(const name of ['dataset_registration','dataset_target','dataset_column']){
      result[name]=await query('SELECT * FROM dbo.'+name+' WHERE release_id=@release',current.release_id)
    }
    for(const [name,rows] of Object.entries(result)) {
      if(rows.length!==Number(current[name])) throw Error('Incomplete release')
    }
    process.stdout.write(JSON.stringify(result))
  } catch {process.exitCode=1} finally {db.close()}
})
