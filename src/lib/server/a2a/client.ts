import {
  ClientFactory,
  DefaultAgentCardResolver,
  JsonRpcTransportFactory,
  RestTransportFactory,
  type Client,
} from "@a2a-js/sdk/client";

import { chooseTransport } from "./agent-card";
import { createAgentFetch } from "./auth";
import { getStoredAgent, patchStoredAgent, type StoredAgent } from "./store";

export async function createA2AClient(agent: StoredAgent): Promise<Client> {
  const fetchImpl = await createAgentFetch(agent);
  const factory = new ClientFactory({
    transports: [
      new JsonRpcTransportFactory({ fetchImpl }),
      new RestTransportFactory({ fetchImpl }),
    ],
    preferredTransports: [agent.transport],
    cardResolver: new DefaultAgentCardResolver({ fetchImpl }),
  });

  return await factory.createFromAgentCard(agent.card);
}

export async function refreshStoredAgentCard(agentId: string) {
  const agent = await getStoredAgent(agentId);
  if (!agent) {
    throw new Error(`Agent ${agentId} was not found.`);
  }

  const client = await createA2AClient(agent);
  const nextCard = await client.getAgentCard();
  const { transport } = chooseTransport(nextCard);

  return await patchStoredAgent(agentId, (current) => ({
    ...current,
    card: nextCard,
    transport,
    hasExtendedCard: current.hasExtendedCard || JSON.stringify(current.card) !== JSON.stringify(nextCard),
  }));
}
