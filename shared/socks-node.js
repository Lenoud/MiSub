// 前端据此决定测试方式，服务端据此校验节点类型，两边共用同一判断。
export function isSocksNodeUrl(url) {
    return /^socks5?:\/\//i.test(String(url || ''));
}
