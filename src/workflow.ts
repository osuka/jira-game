export const workflow = [
  ['todo', 'To do', '#b7c8ef'], ['started', 'Started', '#80d8ff'], ['testing', 'Testing', '#d5b1ff'],
  ['deploying', 'Deploying', '#ffc482'], ['done', 'Done', '#b7ee9d'], ['wont-do', 'Won’t do', '#ffa7aa'],
  ['blocked', 'Blocked', '#ffad78'],
] as const;

export type Status = (typeof workflow)[number][0];
