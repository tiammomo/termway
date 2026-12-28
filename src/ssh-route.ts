export type Route = {
  host: string
  username: string
  port: number
  auth: 'password' | 'key'
}

export function validRoute(value: Route) {
  return value && typeof value.host === 'string' && /^[\da-z.:-]{1,253}$/i.test(value.host) &&
    typeof value.username === 'string' && /^\S{1,128}$/.test(value.username) &&
    Number.isInteger(value.port) && value.port > 0 && value.port <= 65535 &&
    (value.auth === 'password' || value.auth === 'key')
}

// Never copy credentials, key material or fingerprint fields into a host.
export function routeFields({ host, username, port, auth }: Route): Route {
  return { host: host.toLowerCase(), username, port, auth }
}

// A private hostname can identify different machines behind two jump hosts.
export function endpoint(profile: {host:string; port:number; jump?:Route}) {
  const via = profile.jump ? profile.jump.host + ':' + profile.jump.port + ' → ' : ''
  return '[' + via + profile.host + ']:' + profile.port
}
