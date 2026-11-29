const path = require('node:path');
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');
const { users } = require('./users');

const protoPath = path.join(__dirname, 'proto', 'user.proto');
const definition = protoLoader.loadSync(protoPath, { keepCase: true });
const { UserService } = grpc.loadPackageDefinition(definition).user;
const address = '127.0.0.1:50051';

function getUser(call, callback) {
  const user = users.get(call.request.user_id);
  if (!user) {
    return callback({ code: grpc.status.NOT_FOUND, message: 'user not found' });
  }

  callback(null, user);
}

const server = new grpc.Server();
server.addService(UserService.service, { GetUser: getUser });
server.bindAsync(address, grpc.ServerCredentials.createInsecure(), (error) => {
  if (error) {
    console.error(`Could not bind gRPC server to ${address}: ${error.message}`);
    process.exitCode = 1;
    return;
  }

  console.log(`gRPC listening on ${address}`);
});
