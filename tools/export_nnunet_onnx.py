#!/usr/bin/env python3
"""
Exporta um modelo nnU-Net v2 (ex.: pesos do TotalSegmentator) para ONNX + manifesto do SurgiPlan.

Uso:
  pip install TotalSegmentator onnx onnxruntime
  python tools/export_nnunet_onnx.py <pasta_do_modelo_nnunet> <saida.onnx> --id headneck_bones_vessels

<pasta_do_modelo_nnunet> é a pasta que contém plans.json, dataset.json e fold_0/checkpoint_final.pth,
por exemplo  ~/.totalsegmentator/nnunet/results/Dataset776_headneck_bones_vessels_492subj/
             nnUNetTrainer_DASegOrd0_NoMirroring__nnUNetPlans__3d_fullres_high

O ONNX tem entrada  input  [1, 1, pz, py, px]  (imagem normalizada, ordem z,y,x em RAS)
e saída  logits  [1, C, pz, py, px]  (só a saída de maior resolução).
"""
import argparse
import json
import os

import numpy as np
import torch


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("model_dir")
    ap.add_argument("out_onnx")
    ap.add_argument("--id", required=True)
    ap.add_argument("--name", default=None)
    ap.add_argument("--fold", default="0")
    ap.add_argument("--checkpoint", default="checkpoint_final.pth")
    ap.add_argument("--opset", type=int, default=17)
    ap.add_argument("--fp16-weights", action="store_true",
                    help="guarda os pesos em float16 (ficheiro ~metade); o cálculo continua em float32")
    args = ap.parse_args()

    from nnunetv2.inference.predict_from_raw_data import nnUNetPredictor

    pred = nnUNetPredictor(device=torch.device("cpu"), use_mirroring=False, verbose=False)
    pred.initialize_from_trained_model_folder(args.model_dir, use_folds=(args.fold,), checkpoint_name=args.checkpoint)
    net = pred.network
    net.load_state_dict(pred.list_of_parameters[0])
    # só a saída de maior resolução
    if hasattr(net, "decoder") and hasattr(net.decoder, "deep_supervision"):
        net.decoder.deep_supervision = False
    net.eval()

    cm = pred.configuration_manager
    trainer_name = os.path.basename(os.path.normpath(args.model_dir)).split("__")[0]
    # eixos de espelhamento usados na inferência (TTA) por este treinador
    mirror_axes = []
    if not "NoMirroring" in trainer_name:
        mirror_axes = [0, 1] if "onlyMirror01" in trainer_name else [0, 1, 2]
    pm = pred.plans_manager
    patch = [int(x) for x in cm.patch_size]
    spacing = [float(x) for x in cm.spacing]
    labels = pred.dataset_json["labels"]
    classes = {int(v): k for k, v in labels.items() if int(v) > 0}
    num_classes = len(labels)

    x = torch.zeros(1, 1, *patch, dtype=torch.float32)
    with torch.no_grad():
        torch.onnx.export(
            net, x, args.out_onnx, input_names=["input"], output_names=["logits"],
            opset_version=args.opset, do_constant_folding=True, dynamo=False,
        )

    props = pm.foreground_intensity_properties_per_channel["0"]
    scheme = cm.normalization_schemes[0]
    if scheme == "CTNormalization":
        norm = {"type": "ct", "clip": [props["percentile_00_5"], props["percentile_99_5"]], "mean": props["mean"], "std": props["std"]}
    else:
        norm = {"type": "zscore"}

    manifest = {
        "id": args.id,
        "name": args.name or args.id,
        "description": "",
        "onnx": os.path.basename(args.out_onnx),
        "inputName": "input",
        "outputName": "logits",
        "spacing": spacing,
        "patchSize": patch,
        "stepFraction": 0.5,
        "mirrorAxes": mirror_axes,
        "normalization": norm,
        "classes": classes,
        "modality": "CT" if scheme == "CTNormalization" else "MR",
        "license": "ver licença do modelo de origem",
        "source": os.path.normpath(args.model_dir),
    }
    with open(os.path.splitext(args.out_onnx)[0] + ".json", "w") as f:
        json.dump(manifest, f, indent=2, ensure_ascii=False)

    # verificação: PyTorch vs ONNX Runtime num patch aleatório
    import onnxruntime as ort
    rng = np.random.default_rng(0)
    t = rng.normal(0, 1, size=(1, 1, *patch)).astype(np.float32)
    with torch.no_grad():
        ref = net(torch.from_numpy(t)).numpy()
    if args.fp16_weights:
        to_fp16_weights(args.out_onnx)
    sess = ort.InferenceSession(args.out_onnx, providers=["CPUExecutionProvider"])
    out = sess.run(["logits"], {"input": t})[0]
    print(f"classes={num_classes} patch={patch} spacing={spacing}")
    print(f"max |pytorch - onnx| = {np.abs(ref - out).max():.2e}; argmax igual em {(ref.argmax(1) == out.argmax(1)).mean() * 100:.3f}% dos voxels")


def to_fp16_weights(path):
    """Pesos float32 → float16 + nó Cast para float32 (o ONNX Runtime calcula em float32)."""
    import onnx
    from onnx import helper, numpy_helper, TensorProto
    m = onnx.load(path)
    g = m.graph
    casts, keep = [], []
    for init in g.initializer:
        arr = numpy_helper.to_array(init)
        if arr.dtype == np.float32 and arr.size >= 256:
            h = numpy_helper.from_array(arr.astype(np.float16), init.name + "__fp16")
            keep.append(h)
            casts.append(helper.make_node("Cast", [h.name], [init.name], to=TensorProto.FLOAT, name=init.name + "__cast"))
        else:
            keep.append(init)
    del g.initializer[:]
    g.initializer.extend(keep)
    nodes = list(g.node)
    del g.node[:]
    g.node.extend(casts + nodes)
    onnx.save(m, path)


if __name__ == "__main__":
    main()
