import { Schema } from "effect";

export const InstallationId = Schema.Int.pipe(Schema.brand("InstallationId"));
export type InstallationId = typeof InstallationId.Type;

export const RepoId = Schema.Int.pipe(Schema.brand("RepoId"));
export type RepoId = typeof RepoId.Type;

export const PullNumber = Schema.Int.pipe(Schema.brand("PullNumber"));
export type PullNumber = typeof PullNumber.Type;

export class RepoRef extends Schema.Class<RepoRef>("@cucabot/core/RepoRef")({
  id: RepoId,
  owner: Schema.String,
  name: Schema.String,
}) {
  get fullName(): string {
    return `${this.owner}/${this.name}`;
  }
}

export const splitFullName = (
  fullName: string,
): { readonly owner: string; readonly name: string } => {
  const [owner = "", name = ""] = fullName.split("/", 2);
  return { owner, name };
};
