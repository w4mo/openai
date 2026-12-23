export const ROLE_IDS = ["scout", "writer", "verifier", "auditor"] as const;
export type RoleId = (typeof ROLE_IDS)[number];

export function isRoleId(value: string): value is RoleId {
  return (ROLE_IDS as readonly string[]).includes(value);
}
