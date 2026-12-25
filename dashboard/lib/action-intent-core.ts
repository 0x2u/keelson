// The query parameters that open a service's dialog: the links of the command palette and of the lists. A link only ever opens
// the dialog that asks; nothing is deployed, rolled back, promoted or stopped until the operator confirms in it.

type Params = Record<string, string | string[] | undefined>;

export interface ActionIntent {
  /** `?deploy=1` on a service's page: the deploy dialog. */
  deploy: boolean;
  /** `?rollback=1`: the roll back confirmation. */
  rollback: boolean;
  /** `?promote=1`: the promote dialog. */
  promote: boolean;
  /** `?restart=1`: the restart confirmation. */
  restart: boolean;
  /** `?stop=1`: the stop confirmation. */
  stop: boolean;
}

/** No dialog asked for: the controls outside a service's page. */
export const NO_INTENT: ActionIntent = { deploy: false, rollback: false, promote: false, restart: false, stop: false };

export function actionIntent(params: Params): ActionIntent {
  const on = (v: string | string[] | undefined): boolean => (Array.isArray(v) ? v[0] : v) === "1";
  return { deploy: on(params.deploy), rollback: on(params.rollback), promote: on(params.promote), restart: on(params.restart), stop: on(params.stop) };
}
