// cloudflare:sockets 只存在于 Workers 运行时，单元测试用它占位，需要连接时由用例自行 mock。
export function connect() {
    throw new Error('cloudflare:sockets is only available in the Workers runtime');
}
