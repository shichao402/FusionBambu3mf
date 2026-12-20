import array
import base64
import json
import os
import sys
import tempfile
import time

import adsk.core
import adsk.fusion

ATTR_GROUP = 'FusionBambu3mf'
_backup = None


def dispatch(method, path, body):
    if method == 'GET' and path == '/health':
        return 200, health()
    if method == 'GET' and path == '/parameters':
        return 200, parameters_payload()
    if method == 'GET' and path == '/structure':
        return 200, structure_payload()
    if method == 'POST' and path == '/parameters/apply':
        return apply_parameters(body or {})
    if method == 'POST' and path == '/parameters/restore':
        return restore_parameters()
    if method == 'POST' and path == '/export/mesh3mf':
        return export_mesh(body or {})
    if method == 'POST' and path == '/preview/mesh':
        return preview_mesh(body or {})
    if method == 'POST' and path == '/attributes/set':
        return set_attributes(body or {})
    return 404, {'error': '未知路径 {}'.format(path)}


def _design():
    app = adsk.core.Application.get()
    design = adsk.fusion.Design.cast(app.activeProduct)
    if not design:
        raise RuntimeError('当前没有打开的设计')
    return app, design


def _version():
    manifest_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'FusionBambuBridge.manifest')
    try:
        with open(manifest_path, 'r', encoding='utf-8') as handle:
            return json.load(handle).get('version', '')
    except Exception:
        return ''


def health():
    app = adsk.core.Application.get()
    design = adsk.fusion.Design.cast(app.activeProduct) if app else None
    doc = app.activeDocument if app else None
    return {
        'ok': True,
        'version': _version(),
        'documentName': doc.name if doc else '',
        'hasDesign': design is not None,
    }


def parameters():
    _app, design = _design()
    rows = []
    for index in range(design.userParameters.count):
        param = design.userParameters.item(index)
        if not param.isFavorite:
            continue
        rows.append({
            'name': param.name,
            'expression': param.expression,
            'comment': param.comment or '',
            'unit': param.unit or '',
        })
    return rows


def parameters_payload():
    _app, design = _design()
    favs = []
    all_rows = []
    for index in range(design.userParameters.count):
        param = design.userParameters.item(index)
        row = {
            'name': param.name,
            'expression': param.expression,
            'comment': param.comment or '',
            'unit': param.unit or '',
            'isFavorite': bool(param.isFavorite),
        }
        all_rows.append(row)
        if param.isFavorite:
            favs.append({
                'name': row['name'],
                'expression': row['expression'],
                'comment': row['comment'],
                'unit': row['unit'],
            })
    return {'parameters': favs, 'allParameters': all_rows}


def _suppressed(occurrence):
    try:
        return bool(occurrence.isSuppressed)
    except Exception:
        return False


def _read_attrs(entity):
    result = {}
    if not entity:
        return result
    try:
        items = entity.attributes.itemsByGroup(ATTR_GROUP)
    except Exception:
        return result
    for item in items:
        name = (item.name or '').strip()
        value = '' if item.value is None else str(item.value).strip()
        if name and value:
            result[name] = value
    return result


def _merge_attrs(*entities):
    merged = {}
    for entity in entities:
        merged.update(_read_attrs(entity))
    return merged


def _component_node(occurrence, parent_path):
    if not occurrence.isLightBulbOn or _suppressed(occurrence):
        return None
    name = occurrence.name
    path = name if not parent_path else parent_path + '/' + name
    component = occurrence.component
    comp_attrs = _merge_attrs(component, occurrence)
    children = []
    for index in range(component.bRepBodies.count):
        body = component.bRepBodies.item(index)
        if not body.isLightBulbOn:
            continue
        children.append({
            'kind': 'body',
            'name': body.name,
            'componentName': component.name,
            'path': path + '/' + body.name,
            'printIntent': _merge_attrs(component, occurrence, body),
            'children': [],
        })
    for index in range(occurrence.childOccurrences.count):
        child = _component_node(occurrence.childOccurrences.item(index), path)
        if child:
            children.append(child)
    return {
        'kind': 'component',
        'name': name,
        'componentName': component.name,
        'path': path,
        'printIntent': comp_attrs,
        'children': children,
    }


def structure():
    _app, design = _design()
    root = design.rootComponent
    nodes = []
    for index in range(root.occurrences.count):
        node = _component_node(root.occurrences.item(index), '')
        if node:
            nodes.append(node)
    if root.bRepBodies.count:
        root_attrs = _read_attrs(root)
        root_children = []
        for index in range(root.bRepBodies.count):
            body = root.bRepBodies.item(index)
            if not body.isLightBulbOn:
                continue
            root_children.append({
                'kind': 'body',
                'name': body.name,
                'componentName': root.name,
                'path': body.name,
                'printIntent': _merge_attrs(root, body),
                'children': [],
            })
        if root_children:
            nodes.append({
                'kind': 'component',
                'name': root.name,
                'componentName': root.name,
                'path': root.name,
                'printIntent': root_attrs,
                'children': root_children,
            })
    return nodes


def _collect_hidden(occurrence, parent_path, out):
    name = occurrence.name
    path = name if not parent_path else parent_path + '/' + name
    component = occurrence.component
    if _suppressed(occurrence):
        out.append({
            'kind': 'component',
            'name': name,
            'componentName': component.name,
            'path': path,
            'reason': 'suppressed',
        })
        return
    if not occurrence.isLightBulbOn:
        out.append({
            'kind': 'component',
            'name': name,
            'componentName': component.name,
            'path': path,
            'reason': 'hidden',
        })
        return
    for index in range(component.bRepBodies.count):
        body = component.bRepBodies.item(index)
        if not body.isLightBulbOn:
            out.append({
                'kind': 'body',
                'name': body.name,
                'componentName': component.name,
                'path': path + '/' + body.name,
                'reason': 'hidden',
            })
    for index in range(occurrence.childOccurrences.count):
        _collect_hidden(occurrence.childOccurrences.item(index), path, out)


def structure_payload():
    _app, design = _design()
    root = design.rootComponent
    hidden_nodes = []
    for index in range(root.occurrences.count):
        _collect_hidden(root.occurrences.item(index), '', hidden_nodes)
    for index in range(root.bRepBodies.count):
        body = root.bRepBodies.item(index)
        if not body.isLightBulbOn:
            hidden_nodes.append({
                'kind': 'body',
                'name': body.name,
                'componentName': root.name,
                'path': body.name,
                'reason': 'hidden',
            })
    return {
        'nodes': structure(),
        'hiddenNodes': hidden_nodes,
        'designIntent': _read_attrs(design),
    }


def _find_target_in_occurrence(occurrence, parent_path, target_path):
    if not occurrence.isLightBulbOn or _suppressed(occurrence):
        return None
    name = occurrence.name
    path = name if not parent_path else parent_path + '/' + name
    component = occurrence.component
    if path == target_path:
        return component, [], (component, occurrence)
    for index in range(component.bRepBodies.count):
        body = component.bRepBodies.item(index)
        if not body.isLightBulbOn:
            continue
        if path + '/' + body.name == target_path:
            if component.bRepBodies.count == 1:
                return component, [body], (component, occurrence, body)
            return body, [], (component, occurrence, body)
    for index in range(occurrence.childOccurrences.count):
        hit = _find_target_in_occurrence(occurrence.childOccurrences.item(index), path, target_path)
        if hit:
            return hit
    return None


def _resolve_attr_target(design, target_path):
    if not target_path:
        return design, [], (design,)
    root = design.rootComponent
    for index in range(root.occurrences.count):
        hit = _find_target_in_occurrence(root.occurrences.item(index), '', target_path)
        if hit:
            return hit
    if root.bRepBodies.count:
        if target_path == root.name:
            return root, [], (root,)
        for index in range(root.bRepBodies.count):
            body = root.bRepBodies.item(index)
            if not body.isLightBulbOn:
                continue
            if body.name == target_path:
                return body, [], (root, body)
    return None


def set_attributes(body):
    values = body.get('attributes')
    if not isinstance(values, dict):
        return 400, {'error': 'attributes 必须是对象'}
    _app, design = _design()
    target_path = str(body.get('path') or '').strip()
    resolved = _resolve_attr_target(design, target_path)
    if not resolved:
        return 404, {'error': '找不到路径 {}'.format(target_path)}
    target, mirrors, effective_entities = resolved
    for raw_key, raw_value in values.items():
        if not isinstance(raw_key, str):
            continue
        key = raw_key.strip()
        if not key:
            continue
        value = '' if raw_value is None else str(raw_value).strip()
        for mirror in mirrors:
            existing_mirror = mirror.attributes.itemByName(ATTR_GROUP, key)
            if existing_mirror:
                existing_mirror.deleteMe()
        if value == '':
            existing = target.attributes.itemByName(ATTR_GROUP, key)
            if existing:
                existing.deleteMe()
        else:
            target.attributes.add(ATTR_GROUP, key, value)
    adsk.doEvents()
    return 200, {
        'ok': True,
        'path': target_path,
        'attributes': _merge_attrs(*effective_entities),
    }


def apply_parameters(body):
    global _backup
    values = body.get('parameters') or {}
    if not isinstance(values, dict) or not values:
        return 400, {'error': 'parameters 不能为空'}
    _app, design = _design()
    if body.get('backup', True) or _backup is None:
        _backup = {}
        for index in range(design.userParameters.count):
            param = design.userParameters.item(index)
            _backup[param.name] = param.expression
    for name, expression in values.items():
        param = design.userParameters.itemByName(name)
        if not param:
            return 400, {'error': '没有参数 {}'.format(name)}
        param.expression = str(expression)
    adsk.doEvents()
    return 200, {'ok': True}


def restore_parameters():
    global _backup
    if not _backup:
        return 400, {'error': '没有可恢复的参数备份'}
    _app, design = _design()
    for name, expression in _backup.items():
        param = design.userParameters.itemByName(name)
        if param:
            param.expression = expression
    adsk.doEvents()
    _backup = None
    return 200, {'ok': True}


def export_mesh(body):
    _app, design = _design()
    directory = body.get('directory') or tempfile.gettempdir()
    os.makedirs(directory, exist_ok=True)
    path = os.path.join(directory, 'fusion-mesh.3mf')
    if os.path.exists(path):
        os.remove(path)
    options = design.exportManager.createC3MFExportOptions(design.rootComponent, path)
    options.sendToPrintUtility = False
    options.isOneFilePerBody = False
    options.meshRefinement = adsk.fusion.MeshRefinementSettings.MeshRefinementMedium
    design.exportManager.execute(options)
    if not os.path.exists(path):
        return 500, {'error': '导出没有生成文件'}
    return 200, {'path': path}


def _is_identity_matrix(arr):
    ident = (1.0, 0.0, 0.0, 0.0,
             0.0, 1.0, 0.0, 0.0,
             0.0, 0.0, 1.0, 0.0,
             0.0, 0.0, 0.0, 1.0)
    for i in range(16):
        if abs(arr[i] - ident[i]) > 1e-6:
            return False
    return True


def _pack_display_mesh(body, path, mat, force_calc=False):
    dm = None
    if force_calc:
        try:
            calc = body.meshManager.createMeshCalculator()
            calc.setQuality(adsk.fusion.TriangleMeshQualityOptions.LowQualityTriangleMesh)
            dm = calc.calculate()
        except Exception:
            dm = None
    if not dm:
        display_meshes = body.meshManager.displayMeshes
        if display_meshes and display_meshes.count > 0:
            dm = display_meshes.bestMesh
        elif not force_calc:
            calc = body.meshManager.createMeshCalculator()
            calc.setQuality(adsk.fusion.TriangleMeshQualityOptions.LowQualityTriangleMesh)
            dm = calc.calculate()
    if not dm:
        return None
    coords = dm.nodeCoordinatesAsFloat
    indices = dm.nodeIndices
    if not coords or not indices:
        return None

    arr = mat.asArray() if mat else None
    is_ident = (arr is None) or _is_identity_matrix(arr)
    n_verts = len(coords) // 3
    verts = array.array('f')
    min_x = min_y = min_z = float('inf')
    max_x = max_y = max_z = float('-inf')

    if is_ident:
        for i in range(n_verts):
            x = coords[i * 3] * 10.0
            y = coords[i * 3 + 1] * 10.0
            z = coords[i * 3 + 2] * 10.0
            verts.append(x)
            verts.append(y)
            verts.append(z)
            if x < min_x: min_x = x
            if y < min_y: min_y = y
            if z < min_z: min_z = z
            if x > max_x: max_x = x
            if y > max_y: max_y = y
            if z > max_z: max_z = z
    else:
        m00, m01, m02, m03 = arr[0], arr[1], arr[2], arr[3]
        m10, m11, m12, m13 = arr[4], arr[5], arr[6], arr[7]
        m20, m21, m22, m23 = arr[8], arr[9], arr[10], arr[11]
        for i in range(n_verts):
            lx = coords[i * 3]
            ly = coords[i * 3 + 1]
            lz = coords[i * 3 + 2]
            x = (m00 * lx + m01 * ly + m02 * lz + m03) * 10.0
            y = (m10 * lx + m11 * ly + m12 * lz + m13) * 10.0
            z = (m20 * lx + m21 * ly + m22 * lz + m23) * 10.0
            verts.append(x)
            verts.append(y)
            verts.append(z)
            if x < min_x: min_x = x
            if y < min_y: min_y = y
            if z < min_z: min_z = z
            if x > max_x: max_x = x
            if y > max_y: max_y = y
            if z > max_z: max_z = z

    idx_arr = array.array('I', indices)
    if sys.byteorder != 'little':
        verts.byteswap()
        idx_arr.byteswap()

    return {
        'id': path,
        'name': body.name,
        'path': path,
        'vertexCount': n_verts,
        'triangleCount': len(idx_arr) // 3,
        'bboxMm': [round(min_x, 3), round(min_y, 3), round(min_z, 3), round(max_x, 3), round(max_y, 3), round(max_z, 3)],
        'verticesB64': base64.b64encode(verts.tobytes()).decode('ascii'),
        'indicesB64': base64.b64encode(idx_arr.tobytes()).decode('ascii'),
    }


def _collect_preview_meshes(occurrence, parent_path, parent_matrix, out):
    if not occurrence.isLightBulbOn or _suppressed(occurrence):
        return
    name = occurrence.name
    path = name if not parent_path else parent_path + '/' + name
    mat = parent_matrix.copy()
    local = occurrence.transform2
    if local:
        mat.transformBy(local)
    comp = occurrence.component
    for index in range(comp.bRepBodies.count):
        body = comp.bRepBodies.item(index)
        if not body.isLightBulbOn:
            continue
        packed = _pack_display_mesh(body, path + '/' + body.name, mat, force_calc=True)
        if packed:
            out.append(packed)
    for index in range(occurrence.childOccurrences.count):
        _collect_preview_meshes(occurrence.childOccurrences.item(index), path, mat, out)


def preview_mesh(body):
    t0 = time.perf_counter()
    _app, design = _design()
    params = body.get('parameters') or {}
    restore = body.get('restore', True)
    if not isinstance(params, dict):
        return 400, {'error': 'parameters 必须是对象'}

    saved = {}
    if params:
        for name in params:
            param = design.userParameters.itemByName(name)
            if not param:
                return 400, {'error': '没有参数 {}'.format(name)}
            saved[name] = param.expression

    applied = False
    try:
        if params:
            for name, expression in params.items():
                param = design.userParameters.itemByName(name)
                expr_text = str(expression).strip()
                if expr_text:
                    param.expression = expr_text
            applied = True
            adsk.doEvents()

        root = design.rootComponent
        parts = []
        ident = adsk.core.Matrix3D.create()
        for index in range(root.occurrences.count):
            _collect_preview_meshes(root.occurrences.item(index), '', ident, parts)
        for index in range(root.bRepBodies.count):
            b = root.bRepBodies.item(index)
            if not b.isLightBulbOn:
                continue
            packed = _pack_display_mesh(b, b.name, None, force_calc=True)
            if packed:
                parts.append(packed)
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 1)
        return 200, {'ok': True, 'elapsedMs': elapsed_ms, 'parts': parts}
    except Exception as exc:
        return 400, {'error': str(exc)}
    finally:
        if restore and applied and saved:
            for name, expr in saved.items():
                param = design.userParameters.itemByName(name)
                if param and param.expression != expr:
                    param.expression = expr
            adsk.doEvents()
