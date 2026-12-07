let poolPromise;
export function poolOptions(env=process.env) {
  if(!env.DATABASE_URL)throw new Error("Database not configured");
  const url=new URL(env.DATABASE_URL);
  if(!url.hostname||!["postgres:","postgresql:"].includes(url.protocol))throw new Error("Invalid database URL protocol");
  for(const key of url.searchParams.keys()){
    if(/^ssl/i.test(key)||key==="uselibpqcompat")throw new Error("Set TLS options outside the database URL");
  }
  const local=new Set(["localhost","127.0.0.1","[::1]"]);
  const disable=env.PGSSLMODE==="disable";
  if(disable&&!local.has(url.hostname))throw new Error("Plaintext database access is only allowed on loopback");
  const ca=env.PGSSLROOTCERT_PEM?.replace(/\\n/g,"\n");
  return {
    connectionString:url.toString(),ssl:disable?false:{rejectUnauthorized:true,...(ca?{ca}:{})},
    max:3,idleTimeoutMillis:10000,connectionTimeoutMillis:5000,statement_timeout:5000,application_name:"heliogrid-api"
  };
}
export async function getPool() {
  if(!poolPromise){
    const options=poolOptions();
    poolPromise=import("pg").then(({Pool})=>{
      const pool=new Pool(options);
      pool.on("error",error=>console.error("Idle database connection failed",error?.code||"unavailable"));
      return pool;
    }).catch(error=>{poolPromise=undefined;throw error;});
  }
  return poolPromise;
}
