/**
 * SOCKS5 代理测试：建立 TCP 连接，完成方法协商和账号认证（RFC 1928、RFC 1929）。
 *
 * 到认证为止，不让代理再去访问任何第三方地址。
 * 返回值只有状态码和耗时，不带主机、账号或底层错误原文。
 */

const SOCKS_VERSION = 0x05;
const AUTH_VERSION = 0x01;
const METHOD_NONE = 0x00;
const METHOD_PASSWORD = 0x02;
const MAX_FIELD_BYTES = 255;
const TEST_TIMEOUT_MS = 10000;

class Socks5TestFailure extends Error {
    constructor(status, reason) {
        super(reason);
        this.result = { status, reason };
    }
}

const unreachable = (reason) => new Socks5TestFailure('unreachable', reason);
const rejected = (reason) => new Socks5TestFailure('auth_rejected', reason);

// TCP 是字节流，一条应答可能分几次到达，凑够长度再返回。
function createByteReader(readable) {
    const reader = readable.getReader();
    let buffer = new Uint8Array();
    return async (length) => {
        while (buffer.length < length) {
            const { value, done } = await reader.read();
            if (done) throw new Error('connection closed');
            const merged = new Uint8Array(buffer.length + value.length);
            merged.set(buffer);
            merged.set(value, buffer.length);
            buffer = merged;
        }
        const chunk = buffer.slice(0, length);
        buffer = buffer.slice(length);
        return chunk;
    };
}

async function negotiateMethod(writer, read, method) {
    try {
        await writer.write(new Uint8Array([SOCKS_VERSION, 1, method]));
        const [version, selected] = await read(2);
        if (version === SOCKS_VERSION) return selected;
    } catch {
        // 端口能连上但对方直接断开，和答非所问一样，都不是可用的 SOCKS5 服务
    }
    throw unreachable('not_socks5');
}

async function login(writer, read, username, password) {
    const encoder = new TextEncoder();
    const user = encoder.encode(username);
    const pass = encoder.encode(password);
    if (user.length > MAX_FIELD_BYTES || pass.length > MAX_FIELD_BYTES) {
        throw rejected('wrong_account');
    }
    try {
        await writer.write(
            new Uint8Array([AUTH_VERSION, user.length, ...user, pass.length, ...pass])
        );
        const [, status] = await read(2);
        if (status === 0) return;
    } catch {
        // 不少代理遇到错误账号会直接断开，不回失败状态
    }
    throw rejected('wrong_account');
}

async function handshake(socket, { username, password }) {
    try {
        await socket.opened;
    } catch {
        throw unreachable('connect_failed');
    }

    const writer = socket.writable.getWriter();
    const read = createByteReader(socket.readable);
    // 与 Clash、sing-box 客户端一致：有账号就只提供账号密码认证，没有就只提供免认证
    const hasAccount = Boolean(username || password);
    const selected = await negotiateMethod(
        writer,
        read,
        hasAccount ? METHOD_PASSWORD : METHOD_NONE
    );

    if (selected === METHOD_NONE) return;
    if (!hasAccount) throw rejected('account_required');
    if (selected !== METHOD_PASSWORD) throw rejected('password_refused');
    await login(writer, read, username, password);
}

/**
 * @param {{hostname: string, port: number, username?: string, password?: string, tls?: boolean}} proxy
 *        hostname 为 IPv6 时必须带方括号，这是 connect() 的要求
 * @param {{connect: Function, timeoutMs?: number}} options connect 为 cloudflare:sockets 的同名函数
 * @returns {Promise<{status: 'ok', latency: number} | {status: 'auth_rejected'|'unreachable', reason: string}>}
 */
export async function testSocks5Proxy(proxy, { connect, timeoutMs = TEST_TIMEOUT_MS }) {
    const startedAt = Date.now();
    let socket;
    let timer;
    try {
        socket = connect(
            { hostname: proxy.hostname, port: proxy.port },
            { secureTransport: proxy.tls ? 'on' : 'off' }
        );
        // 失败由下面的握手流程判断，这里只避免产生未处理的 rejection
        socket.opened.catch(() => {});
        socket.closed.catch(() => {});
        const timeout = new Promise((_, reject) => {
            timer = setTimeout(() => reject(unreachable('timeout')), timeoutMs);
        });
        await Promise.race([handshake(socket, proxy), timeout]);
        return { status: 'ok', latency: Date.now() - startedAt };
    } catch (error) {
        return error instanceof Socks5TestFailure
            ? error.result
            : { status: 'unreachable', reason: 'connect_failed' };
    } finally {
        clearTimeout(timer);
        socket?.close().catch(() => {});
    }
}
