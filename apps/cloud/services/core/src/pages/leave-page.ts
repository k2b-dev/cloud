/** Keep a mutation loading after a full document navigation starts, until its island leaves with the page. */
export const leavePage = (navigate: () => void): Promise<never> => {
  navigate();
  return new Promise<never>(() => {});
};
