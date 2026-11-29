const path = require('node:path');
const protobuf = require('protobufjs');
const { sampleUser } = require('./users');

function measureSizes() {
  const root = new protobuf.Root();
  root.loadSync(path.join(__dirname, 'proto', 'user.proto'), { keepCase: true });
  const requestType = root.lookupType('user.UserRequest');
  const responseType = root.lookupType('user.UserResponse');
  const request = { user_id: sampleUser.user_id };

  return {
    referenceJsonRequest: Buffer.byteLength(JSON.stringify(request), 'utf8'),
    jsonResponse: Buffer.byteLength(JSON.stringify(sampleUser), 'utf8'),
    protobufRequest: requestType.encode(request).finish().length,
    protobufResponse: responseType.encode(sampleUser).finish().length,
    grpcFraming: 5, // One compression flag byte and four fixed-length size bytes.
  };
}

if (require.main === module) {
  const sizes = measureSizes();
  const grpcRequest = sizes.protobufRequest + sizes.grpcFraming;
  const grpcResponse = sizes.protobufResponse + sizes.grpcFraming;
  const grpcTotal = grpcRequest + grpcResponse;
  const referenceJsonTotal = sizes.referenceJsonRequest + sizes.jsonResponse;

  console.table({
    'REST GET bodies': { request: 0, response: sizes.jsonResponse, total: sizes.jsonResponse },
    'Reference JSON bodies': {
      request: sizes.referenceJsonRequest, response: sizes.jsonResponse, total: referenceJsonTotal,
    },
    'Protobuf messages': {
      request: sizes.protobufRequest,
      response: sizes.protobufResponse,
      total: sizes.protobufRequest + sizes.protobufResponse,
    },
    'gRPC messages with framing': { request: grpcRequest, response: grpcResponse, total: grpcTotal },
  });
  const saved = (total) => ((1 - grpcTotal / total) * 100).toFixed(2);
  console.log(`gRPC size reduction vs REST GET bodies: ${saved(sizes.jsonResponse)}%`);
  console.log(`gRPC size reduction vs reference JSON bodies: ${saved(referenceJsonTotal)}%`);
  console.log('Counts exclude URL, HTTP headers, HTTP/2 frames and transport overhead.');
}

module.exports = { measureSizes };
