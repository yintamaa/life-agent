export type RosterTarget = { agent: string; members: string[] };
export type DispatchChoice = { recipient: string; execute: boolean };

// A direct handoff presents a single plan-and-run action. Forwarded messages
// retain plan review. Changing recipients never transfers an explicit opt-in.
export function dispatchChoice(agent: string, saved: { id: string; members?: string[] } | undefined,
  fromMessage: boolean, choice?: DispatchChoice) {
  const target: RosterTarget = { agent, members: saved?.members ?? [] };
  const recipient = JSON.stringify([fromMessage, saved?.id, target]);
  const execute = !!agent && (choice ? choice.recipient === recipient && choice.execute : !fromMessage);
  const fields = saved ? { team_id: saved.id, team_target: target, auto_start: execute }
    : { team: true, auto_start: execute };
  return { recipient, execute, fields };
}
