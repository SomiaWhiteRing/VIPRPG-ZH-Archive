importScripts("./game-services.js");

const createReplayServices = self.createEasyRpgGameServices;
self.createEasyRpgGameServices = workId => {
  let service = createReplayServices(workId, self.toyGyokuroReplay);
  self.resetToyReplays = () => { service = createReplayServices(workId, self.toyGyokuroReplay); };
  return (name, input) => service(name, input);
};
