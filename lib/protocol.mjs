// Shared by the self-contained Worker archive and the controller.
export const releaseVersion = '1.0.0-rc.29';
export const trialPrompt = '只回复 CLAWPOOL_OK，不要调用工具或修改任何数据。';
export const isReleaseVersion = value => typeof value === 'string' &&
  /^\d{1,5}\.\d{1,5}\.\d{1,5}(?:-rc\.\d{1,5})?$/.test(value);
