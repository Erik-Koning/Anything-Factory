// Where a store keeps the form its data is in (lib/data.ts): one mark per team.
export interface DataMark {
  // The form the data is in.
  version: number;
  // The oldest form whose factory still works with it.
  oldest: number;
  // The steps that brought it here, oldest first.
  steps: { to: number; what: string; changed: number; at: string; factory: string; machine: string }[];
}
export interface DataStore {
  read(): Promise<DataMark | null>;
  // Writes `next` only if the mark is still at `was` (null: none yet). False when someone was first.
  write(next: DataMark, was: DataMark | null): Promise<boolean>;
}
