import { describe, expect, it, vi } from 'vitest';
import { testSocks5Proxy } from '../../functions/services/socks5-test-service.js';

// 主机与账号均为虚构
const PROXY = { hostname: 'proxy.example.com', port: 1080, username: 'demo', password: 'pa:ss' };
const LOGIN = [1, 4, ...Buffer.from('demo'), 5, ...Buffer.from('pa:ss')];

/**
 * 模拟 cloudflare:sockets 的 connect()，script 扮演代理端。
 */
function fakeProxy(script, { refused = false } = {}) {
    const received = [];
    const socket = { closeCalls: 0 };
    const connect = vi.fn(() => {
        const inbound = new TransformStream();
        const outbound = new TransformStream();
        const reader = inbound.readable.getReader();
        const writer = outbound.writable.getWriter();
        if (!refused) {
            const read = async () => {
                const { value } = await reader.read();
                received.push([...value]);
            };
            const write = (bytes) => writer.write(new Uint8Array(bytes));
            script({ read, write, end: () => writer.close() }).catch(() => {});
        }
        return {
            opened: refused ? Promise.reject(new Error('refused')) : Promise.resolve({}),
            closed: new Promise(() => {}),
            readable: outbound.readable,
            writable: inbound.writable,
            close: async () => {
                socket.closeCalls += 1;
            },
        };
    });
    return { connect, received, socket };
}

describe('testSocks5Proxy', () => {
    it('账号正确时返回可用，只发送握手和认证两个报文', async () => {
        const { connect, received, socket } = fakeProxy(async ({ read, write }) => {
            await read();
            await write([5, 2]);
            await read();
            await write([1, 0]);
        });

        const result = await testSocks5Proxy(PROXY, { connect });

        expect(result).toEqual({ status: 'ok', latency: expect.any(Number) });
        expect(received).toEqual([[5, 1, 2], LOGIN]);
        expect(connect).toHaveBeenCalledWith(
            { hostname: 'proxy.example.com', port: 1080 },
            { secureTransport: 'off' }
        );
        expect(socket.closeCalls).toBe(1);
    });

    it('应答拆成多次到达时照常解析', async () => {
        const { connect } = fakeProxy(async ({ read, write }) => {
            await read();
            await write([5]);
            await write([2]);
            await read();
            await write([1]);
            await write([0]);
        });

        expect((await testSocks5Proxy(PROXY, { connect })).status).toBe('ok');
    });

    it.each([
        ['返回失败状态', async ({ write }) => write([1, 1])],
        ['直接断开', async ({ end }) => end()],
    ])('账号错误时代理%s，都报告账号被拒绝', async (_label, reply) => {
        const { connect } = fakeProxy(async (proxy) => {
            await proxy.read();
            await proxy.write([5, 2]);
            await proxy.read();
            await reply(proxy);
        });

        expect(await testSocks5Proxy(PROXY, { connect })).toEqual({
            status: 'auth_rejected',
            reason: 'wrong_account',
        });
    });

    it('账号超过协议上限时不发送认证报文', async () => {
        const { connect, received } = fakeProxy(async ({ read, write }) => {
            await read();
            await write([5, 2]);
            await read();
        });

        const result = await testSocks5Proxy({ ...PROXY, password: 'x'.repeat(256) }, { connect });

        expect(result).toEqual({ status: 'auth_rejected', reason: 'wrong_account' });
        expect(received).toEqual([[5, 1, 2]]);
    });

    it('节点没有账号时只提供免认证方式', async () => {
        const open = fakeProxy(async ({ read, write }) => {
            await read();
            await write([5, 0]);
        });
        const locked = fakeProxy(async ({ read, write }) => {
            await read();
            await write([5, 0xff]);
        });
        const proxy = { hostname: 'proxy.example.com', port: 1080, username: '', password: '' };

        expect((await testSocks5Proxy(proxy, { connect: open.connect })).status).toBe('ok');
        expect(open.received).toEqual([[5, 1, 0]]);
        expect(await testSocks5Proxy(proxy, { connect: locked.connect })).toEqual({
            status: 'auth_rejected',
            reason: 'account_required',
        });
    });

    it('代理不支持账号密码登录时单独说明', async () => {
        const { connect } = fakeProxy(async ({ read, write }) => {
            await read();
            await write([5, 0xff]);
        });

        expect(await testSocks5Proxy(PROXY, { connect })).toEqual({
            status: 'auth_rejected',
            reason: 'password_refused',
        });
    });

    it.each([
        ['HTTP 应答', async ({ write }) => write([...Buffer.from('HTTP/1.1 400')])],
        ['连上后直接断开', async ({ end }) => end()],
    ])('端口不是 SOCKS5 服务（%s）时报告连不上', async (_label, reply) => {
        const { connect } = fakeProxy(async (proxy) => {
            await proxy.read();
            await reply(proxy);
        });

        expect(await testSocks5Proxy(PROXY, { connect })).toEqual({
            status: 'unreachable',
            reason: 'not_socks5',
        });
    });

    it('连接被拒绝或参数无效时报告连不上', async () => {
        const refused = fakeProxy(null, { refused: true });
        const invalid = vi.fn(() => {
            throw new TypeError('invalid address');
        });

        for (const connect of [refused.connect, invalid]) {
            expect(await testSocks5Proxy(PROXY, { connect })).toEqual({
                status: 'unreachable',
                reason: 'connect_failed',
            });
        }
    });

    it('代理一直不应答时按超时处理并关闭连接', async () => {
        const { connect, socket } = fakeProxy(async ({ read }) => read());

        expect(await testSocks5Proxy(PROXY, { connect, timeoutMs: 20 })).toEqual({
            status: 'unreachable',
            reason: 'timeout',
        });
        expect(socket.closeCalls).toBe(1);
    });
});
