import { localDev } from "eve/channels/auth";
import { eveChannel } from "eve/channels/eve";

const authenticate = localDev();

// The runner installs this channel only in the isolated local eval app.
export default eveChannel({
  async auth(request) {
    const dev = await authenticate(request);
    return dev && {
      ...dev,
      principalId: "slack:TTEST:UREVIEW",
      principalType: "user",
      allowAgentInfo: true,
      allowToolStubs: true,
    };
  },
});
