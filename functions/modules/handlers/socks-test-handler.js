/**
 * SOCKS5 节点测试接口
 * 浏览器只能发 HTTP(S) 请求，无法和 SOCKS5 端口握手，因此由 Cloudflare 函数代为测试。
 */

import { StorageFactory } from '../../storage-adapter.js';
import { testSocks5Proxy } from '../../services/socks5-test-service.js';
import { urlToClashProxy } from '../../utils/url-to-clash.js';
import { isSocksNodeUrl } from '../../../shared/socks-node.js';
import { validatePublicNetworkUrl } from '../security-utils.js';
import {
    createErrorResponse,
    createJsonResponse,
    JSON_BODY_LIMITS,
    readJsonWithLimit,
} from '../utils.js';

async function loadConnect() {
    try {
        return (await import('cloudflare:sockets')).connect;
    } catch {
        return null;
    }
}

async function testNode(url) {
    const node = urlToClashProxy(url);
    if (!node?.server || !(node.port > 0 && node.port < 65536)) {
        return { status: 'untestable', reason: 'invalid_link' };
    }

    // 与订阅抓取共用公网地址校验；连接时用校验过的主机名，避免两边对同一地址理解不同
    const host = node.server.includes(':') ? `[${node.server}]` : node.server;
    const target = validatePublicNetworkUrl(`http://${host}`);
    if (!target.ok) return { status: 'unreachable', reason: 'private_address' };

    const tls = node.type === 'socks5-tls';
    // connect() 固定校验证书和主机名，跳过校验或自定义 SNI 的节点测出来只会误报
    if (tls && (node['skip-cert-verify'] || (node.sni && node.sni !== node.server))) {
        return { status: 'untestable', reason: 'tls_options' };
    }

    const connect = await loadConnect();
    if (!connect) return { status: 'untestable', reason: 'runtime' };
    const { port, username, password } = node;
    return testSocks5Proxy(
        { hostname: target.url.hostname, port, username, password, tls },
        { connect }
    );
}

/**
 * 只接受节点 ID，主机、端口和账号一律取自已保存的数据，不能用来探测任意地址。
 */
export async function handleSocksNodeTestRequest(request, env) {
    if (request.method !== 'POST') return createErrorResponse('Method Not Allowed', 405);

    let body;
    try {
        body = await readJsonWithLimit(request, JSON_BODY_LIMITS.auth);
    } catch (error) {
        return createErrorResponse(
            error.status === 413 ? error.message : 'Invalid JSON format',
            error.status || 400
        );
    }

    const id = typeof body?.id === 'string' ? body.id : '';
    const storage = StorageFactory.createAdapter(env, await StorageFactory.getStorageType(env));
    const node = id ? await storage.getSubscriptionById(id) : null;
    if (!node) return createErrorResponse('节点不存在或尚未保存', 404);
    if (!isSocksNodeUrl(node.url)) return createErrorResponse('只能测试 SOCKS5 节点', 400);

    return createJsonResponse({ success: true, data: await testNode(node.url) });
}
