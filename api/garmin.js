// NLT • same-origin, stateless Garmin Personal API relay. No shared account.
const base='https://personal.connectapi.garmin.com'
const origin='https://nate-life-tracker.vercel.app'
const keyName='__Secure-nltGarmin', tokenName='__Secure-nltAccess'
function cookie(name,value,ttl){
  return name+'='+encodeURIComponent(value)+'; Path=/api/garmin; Secure; HttpOnly; SameSite=Strict; Max-Age='+ttl
}
const iso=d=>d.toISOString().slice(0,10)
async function call(path,auth,method='GET'){
  const r=await fetch(base+path,{method,headers:{Authorization:auth,Accept:'*/*'},redirect:'error',cache:'no-store',signal:AbortSignal.timeout(9000)})
  if(!r.ok)throw Object.assign(Error(),{status:r.status})
  if(r.status===204)return []
  const raw=await r.text()
  try{return JSON.parse(raw)}catch{if(method==='POST'&&/^[\w.-]+$/.test(raw.trim()))return raw.trim();throw Object.assign(Error(),{code:'payload'})}
}
module.exports=async function handler(req,res){
  res.setHeader('Cache-Control','private, no-store')
  res.setHeader('Vary','Cookie, Origin')
  res.setHeader('X-Content-Type-Options','nosniff')
  const send=(status,obj)=>res.status(status).json(obj)
  if(req.method!=='POST'||req.headers.origin!==origin||req.headers['x-nlt']!=='recovery'||!req.headers['content-type']?.startsWith('application/json'))return send(403,{error:'origin'})
  const {action,key,days,remember}=req.body||{}
  const clear=[cookie(keyName,'',0),cookie(tokenName,'',0)]
  if(action==='disconnect'){res.setHeader('Set-Cookie',clear);return send(200,{ok:true})}
  if(action==='status')return send(200,{linked:Boolean(req.cookies[keyName]||req.cookies[tokenName])})
  if(!['connect','sync'].includes(action)||![2,7,30,90].includes(days))return send(400,{error:'input'})
  const joining=action==='connect'
  const personal=joining?key:req.cookies[keyName]
  let token=joining?null:req.cookies[tokenName]
  if(!token&&!personal)return send(401,{error:'connect'})
  const safe=v=>typeof v==='string'&&/^[!-~]{1,3500}$/.test(v)&&encodeURIComponent(v).length<=3800
  const reason=e=>e.status|| (e.name==='TimeoutError'?'timeout':e.code==='payload'?'payload':'network')
  let stage='auth'
  try{
    if(!token){
      if(!safe(personal))return send(400,{error:'format'})
      const result=await call('/personalapitoken-service/personal-api/personal-api-key/token','ApiKey '+personal,'POST')
      token=typeof result==='string'?result:result?.access_token||result?.accessToken||result?.token
      if(!safe(token)||!/^[-A-Za-z0-9._~+/]+=*$/.test(token))return send(502,{error:'token'})
      const cookies=[cookie(tokenName,token,23*3600)]
      if(joining)cookies.push(remember===true?cookie(keyName,personal,180*86400):clear[0])
      res.setHeader('Set-Cookie',cookies)
    }
    stage='read'
    const end=new Date().toLocaleDateString('en-CA',{timeZone:'America/Mexico_City'})
    const start=iso(new Date(Date.parse(end)-(days-1)*86400000))
    const query='?startDate='+start+'&endDate='+end
    const jobs=[['summary','/usersummary-service/v2/dailysummaries'+query],['sleep','/sleep-service/sleep/dailySleepSummariesByDate'+query],['hrv','/hrv-service/hrv/daily/'+start+'/'+end],['wake','/usersummary-service/usersummary/daily?calendarDate='+end]]
    const records={},missing=[]
    let issue=0,detail={}
    await Promise.all(jobs.map(async ([kind,path])=>{
      try{
        const obj=await call(path,'Bearer '+token)
        const rows=Array.isArray(obj)?obj:obj?.hrvSummaries||obj?.data||(kind==='wake'?[obj]:null)
        if(!Array.isArray(rows))throw Error()
        for(const row of rows){
          const date=row?.calendarDate
          if(typeof date!=='string'||!/^\d{4}-\d\d-\d\d$/.test(date)||date<start||date>end)continue
          function put(k,v,min,max){
            if(typeof v==='number'&&Number.isFinite(v)&&v>=min&&v<=max)(records[date]??={})[k]=Math.round(v)
          }
          if(kind==='summary'||kind==='wake'){
            let m=row.movement
            if(typeof m==='string'){try{m=JSON.parse(m)}catch{m=null}}
            put('steps',m?.steps?.value??row.totalSteps,0,300000)
            put('burn',row.calories?.burnedTotal??row.totalKilocalories,1,30000)
            put('rest',row.heartRate?.restingValue??row.restingHeartRate,1,260)
            put('stress',row.stress?.avgLevel??row.averageStressLevel,0,100)
            put('peak',row.bodyBattery?.maxValue??row.bodyBatteryHighestValue,1,100)
            put('wake',row.bodyBatteryAtWakeTime??row.bodyBattery?.atWakeTime,1,100)
          }
          if(kind==='sleep'){
            put('minutes',row.sleepTimeSeconds/60,1,1440)
            put('score',row.sleepScores?.overall?.value??row.sleepScores?.OVERALL?.value??row.overallSleepScore,1,100)
          }
          if(kind==='hrv')put('hrv',row.lastNightAvg,1,600)
        }
      }catch(e){detail[kind]=reason(e);missing.push(kind);if(e.status===429||!issue)issue=e.status||502}
    }))
    if(missing.length===jobs.length){
      if(issue===401)res.setHeader('Set-Cookie',cookie(tokenName,'',0))
      return send([401,403,429].includes(issue)?issue:502,{error:'read',detail})
    }
    return send(200,{records,missing,limited:issue===429})
  }catch(e){return send([401,403,429].includes(e.status)?e.status:502,{error:stage,detail:{request:reason(e)}})}
}
