import array
import base64
import json
import os
import shutil
import sys
import tempfile
import time

import adsk.core
import adsk.fusion

ATTR_GROUP = 'FusionBambu3mf'
_backups = {}


class BridgeError(Exception):
    def __init__(self, status, message, extra=None):
        super().__init__(message)
        self.status = status
        self.message = message
        self.extra = extra or {}


def dispatch(method, path, body):
    payload = body if isinstance(body, dict) else {}
    try:
        if method == 'GET' and path == '/health':
            return 200, health()
        if method == 'GET' and path == '/parameters':
            return 200, parameters_payload(payload)
        if method == 'GET' and path == '/structure':
            return 200, structure_payload(payload)
        if method == 'POST' and path == '/parameters/apply':
            return apply_parameters(payload)
        if method == 'POST' and path == '/parameters/restore':
            return restore_parameters(payload)
        if method == 'POST' and path == '/export/mesh3mf':
            return export_mesh(payload)
        if method == 'POST' and path == '/export/f3d':
            return export_f3d(payload)
        if method == 'POST' and path == '/preview/mesh':
            return preview_mesh(payload)
        if method == 'POST' and path == '/attributes/set':
            return set_attributes(payload)
        if method == 'POST' and path == '/document/open':
            return open_document(payload)
        if method == 'POST' and path == '/document/close':
            return close_document(payload)
        return 404, {'error': '未知路径 {}'.format(path)}
    except BridgeError as exc:
        result = {'error': exc.message}
        result.update(exc.extra)
        return exc.status, result


def _safe_data_file(doc):
    try:
        return doc.dataFile if doc else None
    except Exception:
        return None


def _doc_id(doc):
    df = _safe_data_file(doc)
    try:
        return str(df.id) if (df and df.id) else ''
    except Exception:
        return ''


def _doc_design(doc):
    if not doc:
        return None
    try:
        products = doc.products
        if products:
            found = products.itemByProductType('DesignProductType')
            design = adsk.fusion.Design.cast(found)
            if design:
                return design
    except Exception:
        pass
    try:
        app = adsk.core.Application.get()
        if app and app.activeDocument == doc:
            return adsk.fusion.Design.cast(app.activeProduct)
    except Exception:
        pass
    return None


def _has_external_refs(design):
    if not design:
        return False
    try:
        root = design.rootComponent
        for i in range(root.occurrences.count):
            occ = root.occurrences.item(i)
            try:
                if occ.isReferencedComponent:
                    return True
            except Exception:
                continue
    except Exception:
        pass
    return False


def _doc_info(doc, active_doc=None):
    df = _safe_data_file(doc)
    project_name = ''
    project_id = ''
    folder_name = ''
    version_number = None
    doc_id = ''
    if df:
        try:
            doc_id = str(df.id) if df.id else ''
        except Exception:
            doc_id = ''
        try:
            version_number = int(df.versionNumber) if df.versionNumber is not None else None
        except Exception:
            version_number = None
        try:
            parent_project = df.parentProject
            if parent_project:
                project_name = str(parent_project.name or '')
                project_id = str(parent_project.id or '')
        except Exception:
            pass
        try:
            parent_folder = df.parentFolder
            if parent_folder:
                folder_name = str(parent_folder.name or '')
        except Exception:
            pass
    design = _doc_design(doc)
    is_active = False
    try:
        is_active = bool(active_doc is not None and doc == active_doc)
    except Exception:
        is_active = False
    is_saved = False
    is_modified = False
    try:
        is_saved = bool(doc.isSaved)
    except Exception:
        is_saved = False
    try:
        is_modified = bool(doc.isModified)
    except Exception:
        is_modified = False
    return {
        'id': doc_id,
        'name': str(doc.name or '') if doc else '',
        'projectName': project_name,
        'projectId': project_id,
        'folderName': folder_name,
        'versionNumber': version_number,
        'isActive': is_active,
        'isSaved': is_saved,
        'isModified': is_modified,
        'hasDesign': design is not None,
        'hasExternalRefs': _has_external_refs(design),
    }


def _find_open_document(app, doc_id):
    if not app or not doc_id:
        return None
    target = str(doc_id).strip()
    if not target:
        return None
    for index in range(app.documents.count):
        doc = app.documents.item(index)
        if _doc_id(doc) == target:
            return doc
    return None


def _resolve_design(expected_doc_id=None, activate=False):
    app = adsk.core.Application.get()
    if not app:
        raise BridgeError(500, '无法访问 Fusion Application')
    active_doc = app.activeDocument
    expected = str(expected_doc_id or '').strip()
    if expected:
        doc = _find_open_document(app, expected)
        if not doc:
            raise BridgeError(
                409,
                '目标文档未在 Fusion 中打开（当前活动文档：{}）'.format(active_doc.name if active_doc else '无'),
                {
                    'code': 'DOCUMENT_NOT_OPEN',
                    'expectedDocumentId': expected,
                    'activeDocumentId': _doc_id(active_doc),
                    'activeDocumentName': str(active_doc.name or '') if active_doc else '',
                },
            )
        if activate and doc != active_doc:
            doc.activate()
            adsk.doEvents()
            active_doc = app.activeDocument
    else:
        doc = active_doc
        if not doc:
            raise BridgeError(400, '当前没有打开的设计')
    design = _doc_design(doc)
    if not design:
        raise BridgeError(400, '目标文档不包含设计工作空间')
    return app, doc, design


def _design():
    app, _doc, design = _resolve_design(None, activate=False)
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
    active_doc = app.activeDocument if app else None
    active_info = _doc_info(active_doc, active_doc) if active_doc else None
    open_docs = []
    if app:
        for index in range(app.documents.count):
            doc = app.documents.item(index)
            open_docs.append(_doc_info(doc, active_doc))
    return {
        'ok': True,
        'version': _version(),
        'documentId': active_info['id'] if active_info else '',
        'documentName': active_info['name'] if active_info else '',
        'hasDesign': bool(active_info['hasDesign']) if active_info else False,
        'activeDocument': active_info,
        'openDocuments': open_docs,
    }


def _scan_folder_for_file(folder, doc_id, doc_name, depth=0, max_depth=4):
    if not folder or depth > max_depth:
        return None
    name_hit = None
    try:
        files = folder.dataFiles
        for index in range(files.count):
            df = files.item(index)
            if doc_id and str(df.id or '') == doc_id:
                return df
            if not doc_id and doc_name and str(df.name or '') == doc_name:
                return df
            if doc_id and doc_name and str(df.name or '') == doc_name and name_hit is None:
                name_hit = df
    except Exception:
        pass
    try:
        subfolders = folder.dataFolders
        for index in range(subfolders.count):
            hit = _scan_folder_for_file(subfolders.item(index), doc_id, doc_name, depth + 1, max_depth)
            if hit:
                if doc_id and str(hit.id or '') == doc_id:
                    return hit
                if name_hit is None:
                    name_hit = hit
    except Exception:
        pass
    return name_hit


def open_document(body):
    app = adsk.core.Application.get()
    if not app:
        raise BridgeError(500, '无法访问 Fusion Application')
    doc_id = str(body.get('documentId') or '').strip()
    doc_name = str(body.get('documentName') or '').strip()
    project_name = str(body.get('projectName') or '').strip()
    f3d_path = str(body.get('f3dPath') or '').strip()

    if doc_id:
        existing = _find_open_document(app, doc_id)
        if existing:
            if existing != app.activeDocument:
                existing.activate()
                adsk.doEvents()
            return 200, {
                'ok': True,
                'action': 'activated',
                'document': _doc_info(existing, app.activeDocument),
            }

    data_file = None
    if doc_id:
        try:
            data_file = app.data.findFileById(doc_id)
        except Exception:
            data_file = None

    if not data_file and (doc_id or doc_name):
        hub = None
        try:
            hub = app.data.activeHub
        except Exception:
            hub = None
        if hub:
            projects = []
            try:
                for i in range(hub.dataProjects.count):
                    proj = hub.dataProjects.item(i)
                    if project_name and str(proj.name or '') == project_name:
                        projects.insert(0, proj)
                    else:
                        projects.append(proj)
            except Exception:
                projects = []
            for proj in projects:
                try:
                    hit = _scan_folder_for_file(proj.rootFolder, doc_id, doc_name, depth=0, max_depth=4)
                except Exception:
                    hit = None
                if hit:
                    data_file = hit
                    break

    if data_file:
        doc = app.documents.open(data_file, True)
        adsk.doEvents()
        return 200, {
            'ok': True,
            'action': 'opened',
            'document': _doc_info(doc, app.activeDocument),
        }

    if f3d_path and os.path.isfile(f3d_path):
        options = app.importManager.createFusionArchiveImportOptions(f3d_path)
        doc = app.importManager.importToNewDocument(options)
        adsk.doEvents()
        return 200, {
            'ok': True,
            'action': 'imported_f3d',
            'document': _doc_info(doc, app.activeDocument),
        }

    raise BridgeError(
        404,
        '在 Fusion 中找不到对应文档，请确认已登录同一账号或在 Fusion 中手动打开',
        {'code': 'DOCUMENT_NOT_FOUND'},
    )


def close_document(body):
    app = adsk.core.Application.get()
    if not app:
        raise BridgeError(500, '无法访问 Fusion Application')
    doc_id = str(body.get('documentId') or '').strip()
    force_discard = bool(body.get('forceDiscard', False))
    doc = _find_open_document(app, doc_id) if doc_id else app.activeDocument
    if not doc:
        return 200, {'ok': True, 'alreadyClosed': True, 'closed': False}
    info = _doc_info(doc, app.activeDocument)
    if info['isModified'] and not force_discard:
        raise BridgeError(
            409,
            'Fusion 文档「{}」有未保存修改，请先在 Fusion 中保存，或确认丢弃修改关闭'.format(info['name']),
            {'code': 'UNSAVED_CHANGES', 'document': info},
        )
    name = info['name']
    closed = bool(doc.close(False))
    adsk.doEvents()
    return 200, {'ok': closed, 'closed': closed, 'documentName': name}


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


def parameters_payload(body=None):
    expected = (body or {}).get('documentId') or (body or {}).get('expectedDocumentId')
    _app, _doc, design = _resolve_design(expected, activate=False)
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


def _structure_for_design(design):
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


def structure():
    _app, design = _design()
    return _structure_for_design(design)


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


def structure_payload(body=None):
    expected = (body or {}).get('documentId') or (body or {}).get('expectedDocumentId')
    _app, _doc, design = _resolve_design(expected, activate=False)
    root = design.rootComponent
    hidden_nodes = []
    for index in range(root.occurrences.count):
        _collect_hidden(root.occurrences.item(index), '', hidden_nodes)
    for index in range(root.bRepBodies.count):
        body_item = root.bRepBodies.item(index)
        if not body_item.isLightBulbOn:
            hidden_nodes.append({
                'kind': 'body',
                'name': body_item.name,
                'componentName': root.name,
                'path': body_item.name,
                'reason': 'hidden',
            })
    return {
        'nodes': _structure_for_design(design),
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
    _app, _doc, design = _resolve_design(body.get('expectedDocumentId'), activate=True)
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
    values = body.get('parameters') or {}
    if not isinstance(values, dict) or not values:
        return 400, {'error': 'parameters 不能为空'}
    _app, doc, design = _resolve_design(body.get('expectedDocumentId'), activate=True)
    key = _doc_id(doc) or '__active__'
    if body.get('backup', True) or key not in _backups:
        saved = {}
        for index in range(design.userParameters.count):
            param = design.userParameters.item(index)
            saved[param.name] = param.expression
        _backups[key] = saved
    for name, expression in values.items():
        param = design.userParameters.itemByName(name)
        if not param:
            return 400, {'error': '没有参数 {}'.format(name)}
        param.expression = str(expression)
    adsk.doEvents()
    return 200, {'ok': True}


def restore_parameters(body=None):
    _app, doc, design = _resolve_design((body or {}).get('expectedDocumentId'), activate=True)
    key = _doc_id(doc) or '__active__'
    saved = _backups.get(key)
    if not saved:
        return 400, {'error': '没有可恢复的参数备份'}
    for name, expression in saved.items():
        param = design.userParameters.itemByName(name)
        if param:
            param.expression = expression
    adsk.doEvents()
    _backups.pop(key, None)
    return 200, {'ok': True}


def export_mesh(body):
    _app, _doc, design = _resolve_design(body.get('expectedDocumentId'), activate=True)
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


def export_f3d(body):
    target_path = str(body.get('path') or '').strip()
    if not target_path:
        return 400, {'error': 'path 不能为空'}
    app, doc, design = _resolve_design(body.get('expectedDocumentId'), activate=True)
    info = _doc_info(doc, app.activeDocument)
    if info['hasExternalRefs']:
        raise BridgeError(
            409,
            '该设计包含外部链接组件，Fusion 要求导出 .f3z 格式，暂不支持直接导出单文件 .f3d',
            {'code': 'HAS_EXTERNAL_REFS'},
        )
    target_dir = os.path.dirname(os.path.abspath(target_path))
    os.makedirs(target_dir, exist_ok=True)
    stem = os.path.basename(target_path)
    tmp_path = os.path.join(target_dir, '.tmp-{}-{}'.format(os.getpid(), stem))
    if os.path.exists(tmp_path):
        os.remove(tmp_path)
    try:
        options = design.exportManager.createFusionArchiveExportOptions(tmp_path)
        design.exportManager.execute(options)
        if not os.path.exists(tmp_path) or os.path.getsize(tmp_path) <= 0:
            raise BridgeError(500, '导出 .f3d 没有生成有效文件')
        if os.path.exists(target_path):
            shutil.copy2(target_path, target_path + '.bak')
        os.replace(tmp_path, target_path)
    except Exception:
        if os.path.exists(tmp_path):
            try:
                os.remove(tmp_path)
            except Exception:
                pass
        raise
    return 200, {
        'ok': True,
        'path': target_path,
        'documentId': info['id'],
        'versionNumber': info['versionNumber'],
    }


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
    _app, _doc, design = _resolve_design(body.get('expectedDocumentId'), activate=True)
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
