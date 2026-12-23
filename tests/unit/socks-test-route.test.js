import { beforeEach, describe, expect, it, vi } from 'vitest';
import { handleApiRequest } from '../../functions/modules/api-router.js';
import { createSignedToken } from '../../functions/modules/auth-middleware.js';
import { testSocks5Proxy } from '../../functions/services/socks5-test-service.js';
import { SettingsCache } from '../../functions/storage-adapter.js';

const { connect } = vi.hoisted(() => ({ connect: () => {} }));
vi.mock('cloudflare:sockets', () => ({ connect }));
vi.mock('../../functions/services/socks5-test-service.js', () => ({ testSocks5Proxy: vi.fn() }));

// 主机与账号均为虚构
const ACCOUNT = 'demo-user:demo-pass';
const NODES = [
    { id: 'base64', url: `socks://${btoa(ACCOUNT)}@proxy.example.com:1080#A` },
    { id: 'plain', url: `socks5://${ACCOUNT}@203.0.113.7:1081#B` },
    { id: 'ipv6', url: `socks5://${ACCOUNT}@[2606:4700::1]:1082#C` },
    { id: 'tls', url: `socks5://${ACCOUNT}@proxy.example.com:1083?tls=1#D` },
    {
        id: 'tls-insecure',
        url: `socks5://${ACCOUNT}@proxy.example.com:1084?tls=1&allowInsecure=1#E`,
    },
    {
        id: 'tls-sni',
        url: `socks5://${ACCOUNT}@proxy.example.com:1085?tls=1&sni=cdn.example.com#F`,
    },
    { id: 'lan', url: `socks5://${ACCOUNT}@192.168.1.5:1080#G` },
    { id: 'loopback-hex', url: `socks5://${ACCOUNT}@0x7f000001:1080#H` },
    { id: 'broken', url: 'socks5://not-a-link' },
    { id: 'trojan', url: 'trojan://demo-pass@proxy.example.com:443#I' },
];

const env = {
    COOKIE_SECRET: 'test-cookie-secret',
    MISUB_KV: {
        get: async (key) => (key === 'misub_subscriptions_v1' ? JSON.stringify(NODES) : null),
        put: async () => {},
        delete: async () => {},
    },
};

async function send(body, { loggedIn = true, method = 'POST' } = {}) {
    const token = await createSignedToken(env.COOKIE_SECRET, String(Date.now()));
    const cookie = loggedIn ? `auth_session=${token}` : null;
    // 测试环境的 Request 会丢弃 Cookie 请求头，这里只提供接口会读取的字段
    const request = {
        url: 'https://example.com/api/nodes/socks_test',
        method,
        headers: { get: (name) => (name.toLowerCase() === 'cookie' ? cookie : null) },
        text: async () => JSON.stringify(body),
    };
    return handleApiRequest(request, env);
}

describe('POST /api/nodes/socks_test', () => {
    beforeEach(() => {
        SettingsCache.clear();
        testSocks5Proxy.mockReset().mockResolvedValue({ status: 'ok', latency: 12 });
    });

    it('未登录时拒绝，且不会发起连接', async () => {
        const response = await send({ id: 'plain' }, { loggedIn: false });

        expect(response.status).toBe(401);
        expect(testSocks5Proxy).not.toHaveBeenCalled();
    });

    it.each([
        ['base64', { hostname: 'proxy.example.com', port: 1080, tls: false }],
        ['plain', { hostname: '203.0.113.7', port: 1081, tls: false }],
        ['ipv6', { hostname: '[2606:4700::1]', port: 1082, tls: false }],
        ['tls', { hostname: 'proxy.example.com', port: 1083, tls: true }],
    ])('用已保存的 %s 节点测试，响应不带主机和账号', async (id, expected) => {
        const response = await send({ id });
        const text = await response.text();

        expect(response.status).toBe(200);
        expect(JSON.parse(text)).toEqual({ success: true, data: { status: 'ok', latency: 12 } });
        expect(testSocks5Proxy).toHaveBeenCalledWith(
            { ...expected, username: 'demo-user', password: 'demo-pass' },
            { connect }
        );
    });

    it('忽略请求里的地址，不能用来探测未保存的主机', async () => {
        const extra = { url: 'socks5://a:b@198.51.100.9:22', host: '198.51.100.9', port: 22 };

        expect((await send(extra)).status).toBe(404);
        expect((await send({ id: 'missing', ...extra })).status).toBe(404);
        expect((await send({ id: { $ne: null } })).status).toBe(404);
        expect(testSocks5Proxy).not.toHaveBeenCalled();
    });

    it('非 SOCKS5 节点和非 POST 请求直接拒绝', async () => {
        expect((await send({ id: 'trojan' })).status).toBe(400);
        expect((await send(undefined, { method: 'GET' })).status).toBe(405);
        expect(testSocks5Proxy).not.toHaveBeenCalled();
    });

    it.each([
        ['lan', 'unreachable', 'private_address'],
        ['loopback-hex', 'unreachable', 'private_address'],
        ['tls-insecure', 'untestable', 'tls_options'],
        ['tls-sni', 'untestable', 'tls_options'],
        ['broken', 'untestable', 'invalid_link'],
    ])('%s 节点不发起连接，返回 %s / %s', async (id, status, reason) => {
        const response = await send({ id });

        expect((await response.json()).data).toEqual({ status, reason });
        expect(testSocks5Proxy).not.toHaveBeenCalled();
    });
});
