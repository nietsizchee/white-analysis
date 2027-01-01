// Independent recorder canary. It is never a prediction from the historical export.
import { fitBaseline } from "../../server/analysis-b4-baseline.mjs";
import * as f from "../../server/analysis-b5-forward-recorder.mjs";
import { stableStringify, sha256Hex } from "../../server/analysis-d2-bank.mjs";
import { scope } from "./worker.mjs";

const digest = value => sha256Hex(stableStringify(value));
const hour = 3600000, scanTime = Date.UTC(2026,0,15,10);
const decisionTime = scanTime + 120000, targetTime = decisionTime + 4*hour;
const endAt = Math.ceil(targetTime / 300000) * 300000, availableAt = endAt + 420000;
const K = [scope.experimentId,scanTime,"FIX"];
const scoreDefinitionId = "score-v1";

export function modelFixture() {
  const config = {asOf:scanTime-240*hour, snapshotId:"train-only", engine:"offline", scoreDefinitionId};
  const training = Array.from({length:8}, (_,i) => {
    const symbol = "S"+i, t = scanTime-(6-Math.floor(i/4))*26*hour;
    const Y = i%2===0, sign = i%4<2 ? 1 : -1;
    return {...scope,...config,K:[scope.experimentId,t,symbol],C:null,scanTime:t,symbol,strategy:null,
      horizonHours:4, decisionTime:t, endAt:t+4*hour, availableAt:t+4*hour+1000,
      Y, G:Y ? 1.25 : -1.25, status:"valid",labelValid:true,modelFitEligible:true,
      featureEventAt:t-2*hour,featureAvailableAt:t-hour,scoreDefinitionVerified:true,
      asOfVerified:true,featureVerified:true,snapshotVerified:true,score:i<4 ? 75 : 85,
      btc15mChangePct:sign,eth15mChangePct:sign,breadth:50+10*sign};
  });
  const model = fitBaseline(training,{...config,kappa:10,scope});
  if (model.status !== "OK" || !model.frozen) throw Error("fixture_model");
  return model;
}

export async function checkForward(forwardPath,model) {
  const t = decisionTime+1000;
  const features = {snapshotId:"fixture-features",eventAt:decisionTime-10000,availableAt:decisionTime-5000,
    scoreDefinitionId,features:[{id:"rsi",name:"rsi",value:55,unit:"index",sequenceVerified:true}]};
  const policy = {id:"paper-only",version:"1.0.0",mode:"paper",canTrade:false};
  const evidence = f.sealForwardEvidenceBundle({scope,
    candidate:{...scope,K,scanTime,decisionTime,decisionTimeVerified:true,symbol:K[2],score:75,
      candidateId:"fixture-K",scoreDefinitionId,regime:"positive",referencePrice:100,targetTime,endAt},
    featureSnapshot:{...features,featureHash:digest(features)},
    acquisition:{requestStartedAt:t,exportStartedAt:t,pageAcquiredAt:t,receiptAt:t,clockMonotonic:true,cutoffExtended:false},
    policy:{id:policy.id,version:policy.version,hash:digest(policy),payload:policy}});
  const labelEvidence = f.sealForwardLabelEvidence({scope,
    label:{...scope,K,scanTime,decisionTime,symbol:K[2],horizonHours:4,targetTime,endAt,availableAt,close:102,
      closeAt:endAt,Y:true,G:2,status:"valid",labelValid:true,grossStatus:"valid"},
    provenance:{featureSnapshotId:features.snapshotId,featureHash:digest(features),
      labelSnapshotId:"fixture-outcome",source:"verified-b4-labels"}});
  async function withStore(fn) {
    const backend = f.createSqliteForwardStorage({path:forwardPath});
    try { return await fn(f.createForwardPredictionStore({backend})); }
    finally { await backend.close(); }
  }
  const predict = store => f.recordForwardPrediction({scope,store,clock:()=>t,model,evidence});
  const score = (store,time) => f.evaluateForwardLabel({scope,store,clock:()=>time,labelEvidence});
  const saved = await withStore(predict);
  if (!saved.commitConfirmed || saved.status !== "OK") throw Error("forward_prediction");
  await withStore(async store => {
    const prior = await store.readPrediction(K);
    if (prior.payloadHash !== saved.payloadHash || !(await predict(store)).idempotent) throw Error("prediction_replay");
    const early = await score(store,availableAt-1);
    if (early.status !== "ABSTAIN" || (await store.listEvaluations()).length) throw Error("early_label");
    if (!(await score(store,availableAt)).evaluated) throw Error("no_evaluation");
  });
  return withStore(async store => {
    const repeat = await score(store,availableAt+1000);
    const predictions = await store.listPredictions(), scores = await store.listEvaluations();
    if (!repeat.idempotent || repeat.evaluated || predictions.length !== 1 || scores.length !== 1 ||
        scores[0].predictionPayloadHash !== saved.payloadHash) throw Error("evaluation_replay");
    return {predictions:predictions.length, scores:scores.length, early:"ABSTAIN", reopens:2, synthetic:true};
  });
}
