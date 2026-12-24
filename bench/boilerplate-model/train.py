#!/usr/bin/env python3
"""Train a tiny structural LightGBM boilerplate classifier and export DFMB binary + TS module.

Usage:
    python3 bench/boilerplate-model/train.py <dataset dir> <out dir> [options]

Options:
    --num-trees N         Number of boosting trees (default: 48; target 30-60)
    --max-depth N         Max tree depth (default: 4; target 3-4)
    --num-leaves N        Max leaves per tree (default: 2**max_depth - 1, capped at 15)
    --lr F                Learning rate (default: 0.08)
    --min-data-in-leaf N  Minimum samples per leaf (default: 50)
    --lambda-l2 F         L2 regularization (default: 5.0)
    --fixture-weight F    Relative sample weight multiplier for fixture pages (default: 30.0)
    --threshold F         Override keep/drop probability threshold (default: sweep on WCXB valid)
    --seed N              Random seed (default: 42)
    --write-src           Also write src/removals/boilerplate-model-data.ts directly
"""

import argparse
import base64
import csv
import gzip
import json
import math
import os
import struct
import sys
import unicodedata
from collections import Counter, defaultdict

import lightgbm as lgb
import numpy as np

MAGIC = 0x424D4644  # 'DFMB' little-endian
MODEL_VERSION = 2

META_COLS = (
    'page_id',
    'source',
    'split',
    'page_type',
    'domain',
    'block_index',
    'parent_index',
    'is_protected',
    'label',
)


def tokenize(text):
    if not text:
        return []
    out = []
    cur = []
    for ch in str(text).lower():
        code = ord(ch)
        if (
            0x3040 <= code <= 0x309F
            or 0x30A0 <= code <= 0x30FF
            or 0x3400 <= code <= 0x4DBF
            or 0x4E00 <= code <= 0x9FFF
            or 0xF900 <= code <= 0xFAFF
            or 0xAC00 <= code <= 0xD7AF
        ):
            if cur:
                out.append(''.join(cur))
                cur = []
            out.append(ch)
            continue
        cat = unicodedata.category(ch)
        if cat[0] in ('L', 'N') or ch == '_':
            cur.append(ch)
        elif cur:
            out.append(''.join(cur))
            cur = []
    if cur:
        out.append(''.join(cur))
    return out


def word_f1_from_tokens(pred_tokens, gt_counts, gt_len):
    pred_len = len(pred_tokens)
    if gt_len == 0:
        return 1.0 if pred_len == 0 else 0.0
    if pred_len == 0:
        return 0.0
    rem = dict(gt_counts)
    overlap = 0
    for tok in pred_tokens:
        c = rem.get(tok, 0)
        if c > 0:
            overlap += 1
            rem[tok] = c - 1
    p = overlap / pred_len
    r = overlap / gt_len
    return (2.0 * p * r / (p + r)) if (p + r) > 0.0 else 0.0


def open_maybe_gz(path):
    if path.endswith('.gz'):
        return gzip.open(path, 'rt', encoding='utf-8', newline='')
    return open(path, 'r', encoding='utf-8', newline='')


def resolve_data_file(dataset_dir, base_name):
    gz_path = os.path.join(dataset_dir, base_name + '.gz')
    if os.path.exists(gz_path):
        return gz_path
    return os.path.join(dataset_dir, base_name)


def load_blocks_csv(csv_path):
    pages = {}
    page_order = []
    with open_maybe_gz(csv_path) as f:
        reader = csv.reader(f)
        header = next(reader)
        if tuple(header[: len(META_COLS)]) != META_COLS:
            raise ValueError(f'Unexpected blocks.csv header: {header[:len(META_COLS)]}')
        feature_names = header[len(META_COLS) :]
        n_feat = len(feature_names)

        for row in reader:
            pid = row[0]
            source = row[1]
            split = row[2]
            page_type = row[3]
            domain = row[4]
            block_idx = int(row[5])
            parent_idx = int(row[6])
            is_prot = int(row[7])
            lbl_raw = row[8]
            label = -1 if lbl_raw == '' else int(lbl_raw)
            feats = [float(x) for x in row[len(META_COLS) : len(META_COLS) + n_feat]]

            if pid not in pages:
                pages[pid] = {
                    'id': pid,
                    'source': source,
                    'split': split,
                    'page_type': page_type,
                    'domain': domain,
                    'block_indices': [],
                    'parent_indices': [],
                    'is_protected': [],
                    'labels': [],
                    'features': [],
                }
                page_order.append(pid)
            p = pages[pid]
            p['block_indices'].append(block_idx)
            p['parent_indices'].append(parent_idx)
            p['is_protected'].append(is_prot)
            p['labels'].append(label)
            p['features'].append(feats)

    for pid in page_order:
        p = pages[pid]
        order = np.argsort(np.array(p['block_indices'], dtype=np.int32))
        p['block_indices'] = np.array(p['block_indices'], dtype=np.int32)[order]
        p['parent_indices'] = np.array(p['parent_indices'], dtype=np.int32)[order]
        p['is_protected'] = np.array(p['is_protected'], dtype=np.int8)[order]
        p['labels'] = np.array(p['labels'], dtype=np.int8)[order]
        p['features'] = np.array(p['features'], dtype=np.float32)[order]

    return feature_names, [pages[pid] for pid in page_order]


def stack_dataset(page_list, words_idx, fixture_weight=1.0):
    xs, ys, ws = [], [], []
    for p in page_list:
        mask = (p['labels'] >= 0) & (p['is_protected'] == 0)
        if not np.any(mask):
            continue
        feats = p['features'][mask]
        labels = p['labels'][mask]
        words = feats[:, words_idx].astype(np.float64)
        raw_w = np.sqrt(np.maximum(1.0, words))
        # Normalize per-page weight so huge pages don't drown out normal pages
        norm_w = raw_w * (50.0 / max(1e-6, float(np.sum(raw_w))))
        if p['source'] == 'fixture':
            norm_w = norm_w * fixture_weight
        xs.append(feats)
        ys.append(labels)
        ws.append(norm_w)
    if not xs:
        return (
            np.zeros((0, 0), dtype=np.float32),
            np.zeros((0,), dtype=np.int32),
            np.zeros((0,), dtype=np.float64),
        )
    return np.vstack(xs), np.concatenate(ys).astype(np.int32), np.concatenate(ws)


def pack_tree(node):
    f, t, l, r, v = [], [], [], [], []

    def visit(n):
        if 'split_feature' not in n:
            leaf_idx = len(v)
            v.append(float(n['leaf_value']))
            return -1 - leaf_idx
        if n.get('decision_type', '<=') != '<=':
            raise ValueError(f"Unsupported LightGBM decision_type: {n.get('decision_type')}")
        node_idx = len(f)
        f.append(int(n['split_feature']))
        t.append(float(n['threshold']))
        l.append(0)
        r.append(0)
        l[node_idx] = visit(n['left_child'])
        r[node_idx] = visit(n['right_child'])
        return node_idx

    visit(node)
    if len(f) > 127 or len(v) > 128:
        raise ValueError(f'Tree exceeds int8 child range (nodes={len(f)}, leaves={len(v)})')
    return {'f': f, 't': t, 'l': l, 'r': r, 'v': v}


def export_booster_trees(booster):
    best_iter = (
        booster.best_iteration
        if booster.best_iteration and booster.best_iteration > 0
        else booster.current_iteration()
    )
    dump = booster.dump_model(num_iteration=best_iter)
    return [pack_tree(info['tree_structure']) for info in dump['tree_info']], best_iter


def encode_dfmb(trees, num_features, threshold):
    num_trees = len(trees)
    topo_bits = []
    feat_bytes = bytearray()
    thresh_vals = []
    raw_leaves = []

    for tr in trees:
        f_arr, t_arr, l_arr, r_arr, v_arr = tr['f'], tr['t'], tr['l'], tr['r'], tr['v']
        if not f_arr:
            topo_bits.append(0)
            raw_leaves.append(v_arr[0])
            continue

        def ser(node):
            if node < 0:
                topo_bits.append(0)
                raw_leaves.append(v_arr[-1 - node])
            else:
                topo_bits.append(1)
                feat_bytes.append(f_arr[node] & 0xFF)
                thresh_vals.append(t_arr[node])
                ser(l_arr[node])
                ser(r_arr[node])

        ser(0)

    # Center tree 0's bias into base_score so all residual leaves quantize tightly in int8
    t0_leaves = len(trees[0]['v']) if trees else 0
    base_score = sum(raw_leaves[:t0_leaves]) / t0_leaves if t0_leaves else 0.0
    centered = [v - base_score if i < t0_leaves else v for i, v in enumerate(raw_leaves)]
    max_abs = max((abs(v) for v in centered), default=0.0)
    leaf_scale = (max_abs / 127.0) if max_abs > 0.0 else 1.0
    leaf_q = [max(-127, min(127, round(v / leaf_scale))) for v in centered]

    topo_bytes = bytearray((len(topo_bits) + 7) // 8)
    for i, bit in enumerate(topo_bits):
        if bit:
            topo_bytes[i >> 3] |= 1 << (i & 7)

    if num_features > 64:
        raise ValueError(f'DFMB v2 6-bit feature packing supports at most 64 features (got {num_features})')
    feat_packed = bytearray((len(feat_bytes) * 6 + 7) // 8)
    for i, f_val in enumerate(feat_bytes):
        bp = i * 6
        bi = bp >> 3
        sh = bp & 7
        feat_packed[bi] |= (f_val << sh) & 0xFF
        if sh > 2:
            feat_packed[bi + 1] |= f_val >> (8 - sh)

    total_nodes = len(thresh_vals)
    total_leaves = len(leaf_q)

    buf = bytearray()
    buf += struct.pack(
        '<IBBHHHfffHH',
        MAGIC,
        MODEL_VERSION,
        0,
        num_trees,
        num_features,
        0,
        float(threshold),
        float(base_score),
        float(leaf_scale),
        total_nodes,
        total_leaves,
    )
    buf += topo_bytes
    buf += feat_packed
    if total_nodes:
        buf += struct.pack(f'<{total_nodes}e', *thresh_vals)
    if total_leaves:
        buf += struct.pack(f'<{total_leaves}b', *leaf_q)
    return bytes(buf)


def decode_dfmb(data):
    (
        magic,
        version,
        _flags,
        num_trees,
        num_features,
        _res,
        threshold,
        base_score,
        leaf_scale,
        total_nodes,
        total_leaves,
    ) = struct.unpack_from('<IBBHHHfffHH', data, 0)
    assert magic == MAGIC, f'Bad magic: {magic:#x}'
    assert version == MODEL_VERSION, f'Bad version: {version}'
    off = 28
    topo_off = off
    off += (total_nodes + total_leaves + 7) // 8

    node_offsets = np.zeros(num_trees + 1, dtype=np.int32)
    leaf_offsets = np.zeros(num_trees + 1, dtype=np.int32)
    left = np.zeros(total_nodes, dtype=np.int8)
    right = np.zeros(total_nodes, dtype=np.int8)
    bit_pos = 0
    n_sum = 0
    l_sum = 0

    for k in range(num_trees):
        node_offsets[k] = n_sum
        leaf_offsets[k] = l_sum
        local_n = 0
        local_l = 0

        def build():
            nonlocal bit_pos, local_n, local_l
            bit = (data[topo_off + (bit_pos >> 3)] >> (bit_pos & 7)) & 1
            bit_pos += 1
            if bit == 0:
                idx = -1 - local_l
                local_l += 1
                return idx
            idx = local_n
            local_n += 1
            left[n_sum + idx] = build()
            right[n_sum + idx] = build()
            return idx

        build()
        n_sum += local_n
        l_sum += local_l

    node_offsets[num_trees] = n_sum
    leaf_offsets[num_trees] = l_sum

    feat = np.empty(total_nodes, dtype=np.uint8)
    feat_bytes_len = (total_nodes * 6 + 7) // 8
    for i in range(total_nodes):
        bp = i * 6
        bi = off + (bp >> 3)
        sh = bp & 7
        lo = data[bi] >> sh
        hi = (data[bi + 1] << (8 - sh)) if sh > 2 else 0
        feat[i] = (lo | hi) & 63
    off += feat_bytes_len
    thresh = np.frombuffer(data, dtype='<f2', count=total_nodes, offset=off).astype(np.float32)
    off += total_nodes * 2
    leaf_q = np.frombuffer(data, dtype=np.int8, count=total_leaves, offset=off)
    leaf = (leaf_q.astype(np.float32)) * float(leaf_scale)
    off += total_leaves
    assert off == len(data), f'Trailing bytes: {off} != {len(data)}'

    return {
        'num_trees': num_trees,
        'num_features': num_features,
        'threshold': threshold,
        'base_score': base_score,
        'node_offsets': node_offsets,
        'leaf_offsets': leaf_offsets,
        'feat': feat,
        'left': left,
        'right': right,
        'thresh': thresh,
        'leaf': leaf,
    }


def eval_decoded_dfmb(model, X):
    X32 = np.ascontiguousarray(X, dtype=np.float32)
    n = X32.shape[0]
    margins = np.full(n, float(model['base_score']), dtype=np.float64)
    num_trees = model['num_trees']
    node_offsets = model['node_offsets']
    leaf_offsets = model['leaf_offsets']
    feat = model['feat']
    left = model['left']
    right = model['right']
    thresh = model['thresh']
    leaf = model['leaf']

    for k in range(num_trees):
        n_off = int(node_offsets[k])
        l_off = int(leaf_offsets[k])
        if n_off == int(node_offsets[k + 1]):
            margins += float(leaf[l_off])
            continue
        for i in range(n):
            row = X32[i]
            node = 0
            while node >= 0:
                idx = n_off + node
                node = int(left[idx]) if row[feat[idx]] <= thresh[idx] else int(right[idx])
            margins[i] += float(leaf[l_off + (-1 - node)])

    probs = np.empty(n, dtype=np.float64)
    for i in range(n):
        m = margins[i]
        if m >= 0.0:
            probs[i] = 1.0 / (1.0 + math.exp(-m))
        else:
            em = math.exp(m)
            probs[i] = em / (1.0 + em)
    return probs


def simulate_page_pruning_f1(page, scores, eval_item, threshold):
    block_indices = page['block_indices']
    parent_indices = page['parent_indices']
    is_prot = page['is_protected']

    dropped_by_block = {}
    for i in range(len(block_indices)):
        b_idx = int(block_indices[i])
        p_idx = int(parent_indices[i])
        if p_idx >= 0 and dropped_by_block.get(p_idx, False):
            dropped_by_block[b_idx] = True
            continue
        if is_prot[i]:
            dropped_by_block[b_idx] = False
            continue
        dropped_by_block[b_idx] = bool(scores[i] < threshold)

    kept_tokens = []
    for owner_idx, u_prot, u_toks in eval_item['unit_toks']:
        if u_prot or owner_idx < 0 or not dropped_by_block.get(owner_idx, False):
            kept_tokens.extend(u_toks)

    # Index/listing recovery matches defuddle.ts postExactSnap (< 50 words kept)
    if len(kept_tokens) < 50 and eval_item['all_len'] > len(kept_tokens):
        kept_tokens = eval_item['all_toks']

    return word_f1_from_tokens(kept_tokens, eval_item['gt_counts'], eval_item['gt_len'])


def write_ts_data_file(path, b64_str, meta_comment):
    lines = [
        f'// {meta_comment}',
        '// Generated by bench/boilerplate-model/train.py',
        f"export const BOILERPLATE_MODEL_B64 = '{b64_str}';",
        '',
    ]
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))


def main():
    parser = argparse.ArgumentParser(description='Train tiny LightGBM boilerplate GBDT for Defuddle.')
    parser.add_argument('dataset_dir', help='Directory containing blocks.csv and valid-eval.json')
    parser.add_argument('out_dir', help='Output directory for model.bin, model.json, boilerplate-model-data.ts')
    parser.add_argument('--num-trees', type=int, default=48)
    parser.add_argument('--max-depth', type=int, default=4)
    parser.add_argument('--num-leaves', type=int, default=0)
    parser.add_argument('--lr', type=float, default=0.08)
    parser.add_argument('--min-data-in-leaf', type=int, default=50)
    parser.add_argument('--lambda-l2', type=float, default=5.0)
    parser.add_argument('--fixture-weight', type=float, default=30.0)
    parser.add_argument('--threshold', type=float, default=None)
    parser.add_argument('--seed', type=int, default=42)
    parser.add_argument('--write-src', action='store_true', help='Also write src/removals/boilerplate-model-data.ts')
    args = parser.parse_args()

    dataset_dir = os.path.abspath(args.dataset_dir)
    out_dir = os.path.abspath(args.out_dir)
    os.makedirs(out_dir, exist_ok=True)

    csv_path = resolve_data_file(dataset_dir, 'blocks.csv')
    eval_path = resolve_data_file(dataset_dir, 'valid-eval.json')

    feature_names, pages = load_blocks_csv(csv_path)
    words_idx = feature_names.index('words')

    train_pages = [p for p in pages if p['split'] == 'train']
    valid_pages = [p for p in pages if p['split'] == 'valid']
    wcxb_train = [p for p in train_pages if p['source'] == 'wcxb']
    fixture_train = [p for p in train_pages if p['source'] == 'fixture']

    # Verify strict domain disjointness between WCXB train and WCXB valid
    train_domains = {p['domain'] for p in wcxb_train}
    valid_domains = {p['domain'] for p in valid_pages}
    overlap_domains = train_domains & valid_domains
    if overlap_domains:
        raise RuntimeError(f'Domain leakage between train and valid: {len(overlap_domains)} shared domains')

    X_tr, y_tr, w_tr = stack_dataset(train_pages, words_idx, fixture_weight=args.fixture_weight)
    X_va, y_va, w_va = stack_dataset(valid_pages, words_idx, fixture_weight=1.0)
    X_fx, y_fx, _ = stack_dataset(fixture_train, words_idx, fixture_weight=1.0)

    print(
        f'Loaded {len(wcxb_train)} WCXB train pages ({len(train_domains)} domains), '
        f'{len(fixture_train)} fixture pages, '
        f'{len(valid_pages)} WCXB valid pages ({len(valid_domains)} domains), '
        f'{len(feature_names)} features'
    )
    print(
        f'Train labeled blocks: {len(y_tr)} (keep={int(np.sum(y_tr == 1))}, drop={int(np.sum(y_tr == 0))}, '
        f'drop={100.0 * np.mean(y_tr == 0):.1f}%)'
    )
    print(
        f'Fixture labeled blocks: {len(y_fx)} (keep={int(np.sum(y_fx == 1))}, drop={int(np.sum(y_fx == 0))}, '
        f'drop={100.0 * np.mean(y_fx == 0):.1f}%)'
    )
    print(
        f'Valid labeled blocks: {len(y_va)} (keep={int(np.sum(y_va == 1))}, drop={int(np.sum(y_va == 0))}, '
        f'drop={100.0 * np.mean(y_va == 0):.1f}%)'
    )

    num_leaves = args.num_leaves if args.num_leaves > 0 else min(15, (1 << args.max_depth) - 1)
    params = {
        'objective': 'binary',
        'metric': 'binary_logloss',
        'boosting_type': 'gbdt',
        'max_depth': args.max_depth,
        'num_leaves': num_leaves,
        'learning_rate': args.lr,
        'min_data_in_leaf': args.min_data_in_leaf,
        'feature_fraction': 0.85,
        'bagging_fraction': 0.85,
        'bagging_freq': 1,
        'lambda_l2': args.lambda_l2,
        'feature_pre_filter': False,
        'seed': args.seed,
        'verbose': -1,
    }

    dtrain = lgb.Dataset(X_tr, label=y_tr, weight=w_tr, feature_name=feature_names, free_raw_data=False)
    valid_sets = []
    callbacks = []
    if len(y_va) > 0:
        dval = lgb.Dataset(X_va, label=y_va, weight=w_va, feature_name=feature_names, reference=dtrain, free_raw_data=False)
        valid_sets = [dval]
        callbacks = [lgb.early_stopping(stopping_rounds=15, verbose=False)]

    booster = lgb.train(
        params,
        dtrain,
        num_boost_round=args.num_trees,
        valid_sets=valid_sets,
        callbacks=callbacks,
    )
    trees, best_iter = export_booster_trees(booster)

    # Encode to DFMB v2 binary (temporary threshold 0.5) and verify quantized parity
    tmp_bin = encode_dfmb(trees, len(feature_names), 0.5)
    decoded = decode_dfmb(tmp_bin)

    valid_scores = {}
    diff_sum = 0.0
    diff_count = 0
    max_diff = 0.0
    for p in valid_pages:
        lgb_p = booster.predict(p['features'], num_iteration=best_iter)
        dfmb_p = eval_decoded_dfmb(decoded, p['features'])
        if len(lgb_p):
            diffs = np.abs(lgb_p - dfmb_p)
            diff_sum += float(np.sum(diffs))
            diff_count += len(diffs)
            d = float(np.max(diffs))
            if d > max_diff:
                max_diff = d
        valid_scores[p['id']] = dfmb_p

    mean_diff = diff_sum / max(1, diff_count)
    print(f'DFMB v2 roundtrip self-check vs LightGBM: mean={mean_diff:.2e}, max={max_diff:.2e}')
    if mean_diff > 5e-3:
        raise RuntimeError(f'DFMB v2 binary predictions diverged from LightGBM (mean_diff={mean_diff:.2e})')

    # Sweep threshold on WCXB valid using exact top-down tree pruning
    with open_maybe_gz(eval_path) as f:
        valid_eval_raw = json.load(f)

    eval_items = []
    for p in valid_pages:
        raw = valid_eval_raw.get(p['id'])
        if not raw:
            continue
        gt_toks = tokenize(raw['gt'])
        unit_toks = [(int(o), int(pr), tokenize(txt)) for o, pr, txt in raw['units']]
        all_toks = [t for _, _, toks in unit_toks for t in toks]
        eval_items.append(
            {
                'page': p,
                'scores': valid_scores[p['id']],
                'gt_counts': Counter(gt_toks),
                'gt_len': len(gt_toks),
                'unit_toks': unit_toks,
                'all_toks': all_toks,
                'all_len': len(all_toks),
            }
        )

    best_thr = args.threshold if args.threshold is not None else 0.5
    best_f1 = -1.0
    best_f1s = []
    if eval_items:
        steps = [int(round(args.threshold * 100))] if args.threshold is not None else list(range(15, 86))
        for step in steps:
            thr = round(step * 0.01, 2)
            f1s = [simulate_page_pruning_f1(it['page'], it['scores'], it, thr) for it in eval_items]
            mean_f1 = sum(f1s) / len(f1s)
            if mean_f1 > best_f1:
                best_f1 = mean_f1
                best_thr = thr
                best_f1s = f1s

    # Final binary & TS export with chosen threshold
    final_bin = encode_dfmb(trees, len(feature_names), best_thr)
    b64_str = base64.b64encode(final_bin).decode('ascii')
    bin_gz = len(gzip.compress(final_bin, compresslevel=9))
    b64_gz = len(gzip.compress(b64_str.encode('ascii'), compresslevel=9))

    total_nodes = sum(len(t['f']) for t in trees)
    total_leaves = sum(len(t['v']) for t in trees)

    bin_path = os.path.join(out_dir, 'model.bin')
    with open(bin_path, 'wb') as f:
        f.write(final_bin)

    meta_comment = (
        f'DFMB v{MODEL_VERSION}: {len(trees)} trees, max_depth={args.max_depth}, '
        f'nodes={total_nodes}, leaves={total_leaves}, features={len(feature_names)}, '
        f'threshold={best_thr:.2f}, raw={len(final_bin)}B, gz={bin_gz}B'
    )
    ts_out_path = os.path.join(out_dir, 'boilerplate-model-data.ts')
    write_ts_data_file(ts_out_path, b64_str, meta_comment)

    if args.write_src:
        repo_root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '../..'))
        src_ts_path = os.path.join(repo_root, 'src/removals/boilerplate-model-data.ts')
        write_ts_data_file(src_ts_path, b64_str, meta_comment)
        print(f'Updated {src_ts_path}')

    # Feature importance summary
    gains = booster.feature_importance(importance_type='gain')
    top_feats = sorted(zip(feature_names, gains.tolist()), key=lambda x: -x[1])

    # Fixture block accuracy at best_thr
    fx_probs = eval_decoded_dfmb(decoded, X_fx) if len(y_fx) else np.array([])
    fx_pred = (fx_probs >= best_thr).astype(np.int32) if len(y_fx) else np.array([])
    fx_acc = float(np.mean(fx_pred == y_fx)) if len(y_fx) else 0.0
    fx_keep_rec = float(np.mean(fx_pred[y_fx == 1] == 1)) if np.any(y_fx == 1) else 0.0
    fx_drop_rec = float(np.mean(fx_pred[y_fx == 0] == 0)) if np.any(y_fx == 0) else 0.0

    # Valid block accuracy at best_thr
    va_probs = eval_decoded_dfmb(decoded, X_va) if len(y_va) else np.array([])
    va_pred = (va_probs >= best_thr).astype(np.int32) if len(y_va) else np.array([])
    va_acc = float(np.mean(va_pred == y_va)) if len(y_va) else 0.0
    va_keep_rec = float(np.mean(va_pred[y_va == 1] == 1)) if np.any(y_va == 1) else 0.0
    va_drop_rec = float(np.mean(va_pred[y_va == 0] == 0)) if np.any(y_va == 0) else 0.0

    by_type = defaultdict(list)
    for it, score in zip(eval_items, best_f1s):
        by_type[it['page']['page_type']].append(score)

    json_summary = {
        'featureNames': feature_names,
        'threshold': best_thr,
        'numTrees': len(trees),
        'maxDepth': args.max_depth,
        'numLeaves': num_leaves,
        'totalNodes': total_nodes,
        'totalLeaves': total_leaves,
        'rawBytes': len(final_bin),
        'gzBytes': bin_gz,
        'b64Bytes': len(b64_str),
        'b64GzBytes': b64_gz,
        'validWordF1': round(best_f1, 4),
        'validWordF1ByType': {k: round(sum(v) / len(v), 4) for k, v in sorted(by_type.items())},
        'validBlockAcc': round(va_acc, 4),
        'fixtureBlockAcc': round(fx_acc, 4),
        'topFeatures': [[k, round(v, 2)] for k, v in top_feats[:20]],
        'trees': trees,
    }
    json_path = os.path.join(out_dir, 'model.json')
    with open(json_path, 'w', encoding='utf-8') as f:
        json.dump(json_summary, f, separators=(',', ':'))

    print(f'\nModel: {len(trees)} trees (max_depth={args.max_depth}, num_leaves={num_leaves}, nodes={total_nodes}, leaves={total_leaves})')
    print(f'Size: model.bin={len(final_bin)} B ({len(final_bin)/1024:.2f} KB raw, {bin_gz/1024:.2f} KB gz); b64={len(b64_str)/1024:.2f} KB raw, {b64_gz/1024:.2f} KB gz')
    print(f'Best threshold: {best_thr:.2f}')
    print(f'Valid block acc={va_acc:.4f} (keep_recall={va_keep_rec:.4f}, drop_recall={va_drop_rec:.4f})')
    print(f'Fixture block acc={fx_acc:.4f} (keep_recall={fx_keep_rec:.4f}, drop_recall={fx_drop_rec:.4f})')
    if eval_items:
        print(f'WCXB valid pruning word-F1 ({len(eval_items)} pages): {best_f1:.4f}')
        for ptype in sorted(by_type.keys(), key=lambda k: (-len(by_type[k]), k)):
            vals = by_type[ptype]
            print(f'  {ptype:<15s} ({len(vals):3d} pages): {sum(vals)/len(vals):.4f}')
    print('\nTop 15 features by gain:')
    for name, gain in top_feats[:15]:
        print(f'  {name:<26s} {gain:10.1f}')
    print(f'\nWrote:\n  {bin_path}\n  {ts_out_path}\n  {json_path}')


if __name__ == '__main__':
    main()
