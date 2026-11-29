const assert = require('node:assert/strict');
const path = require('node:path');
const { test } = require('node:test');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const { measureSizes } = require('./measure-size');

const protoPath = path.join(__dirname, 'proto', 'user.proto');
const definition = protoLoader.loadSync(protoPath, { keepCase: true });
const { UserService } = grpc.loadPackageDefinition(definition).user;

function restGet(id) {
  return fetch(`http://127.0.0.1:3000/users/${id}`, { signal: AbortSignal.timeout(5000) });
}

function grpcGet(client, request) {
  return new Promise((resolve, reject) => {
    client.GetUser(request, { deadline: Date.now() + 5000 }, (error, user) => {
      if (error) return reject(error);
      resolve(user);
    });
  });
}

test('both transports return the same complete user and the size script matches the serializers', async (t) => {
  const client = new UserService('127.0.0.1:50051', grpc.credentials.createInsecure());
  t.after(() => client.close());

  const request = { user_id: 'u-42' };
  const [rest, user] = await Promise.all([restGet(request.user_id), grpcGet(client, request)]);
  assert.equal(rest.status, 200);
  assert.match(rest.headers.get('content-type'), /^application\/json/);
  const json = await rest.text();
  assert.deepEqual(JSON.parse(json), user);
  assert.deepEqual(user, {
    user_id: 'u-42',
    name: 'Anika Rahman',
    email: 'anika@example.com',
    created_at: '2024-03-15T08:42:11Z',
    preferences: { theme: 'dark', language: 'en-US', email_opt_in: true, page_size: 25 },
    tags: ['beta-tester', 'newsletter', 'power-user', 'founding-member'],
  });

  const sizes = measureSizes();
  const method = UserService.service.GetUser;
  assert.equal(sizes.jsonResponse, Buffer.byteLength(json, 'utf8'));
  assert.equal(sizes.protobufRequest, method.requestSerialize(request).length);
  assert.equal(sizes.protobufResponse, method.responseSerialize(user).length);
  assert.deepEqual([...method.requestSerialize(request)], [0x0a, 0x04, 0x75, 0x2d, 0x34, 0x32]);
  assert.equal(method.requestSerialize({}).length, 0);
});

test('both transports reject unknown IDs, including inherited JavaScript property names', async (t) => {
  const client = new UserService('127.0.0.1:50051', grpc.credentials.createInsecure());
  t.after(() => client.close());

  for (const id of ['missing', 'constructor']) {
    const response = await restGet(id);
    assert.equal(response.status, 404);
    assert.deepEqual(await response.json(), { error: 'not_found' });
    await assert.rejects(grpcGet(client, { user_id: id }), { code: grpc.status.NOT_FOUND });
  }

  await assert.rejects(grpcGet(client, {}), { code: grpc.status.NOT_FOUND });
});
