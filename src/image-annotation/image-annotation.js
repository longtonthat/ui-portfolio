$().ready(function() {
    const annotationData = {
        dataMap: createAnnotationDataMap(_annotations),
        lastUpdated: null,
    }
    const imageInstances = new Map();
    let maxAnnotationId = 0;

    // Configuration
    const ANNOTATION_CONFIG = {
        zIndex: 10,
        defaultStrokeWidth: 3,
        arrowHeadLength: 15,
        colors: ['#e74c3c', '#f39c12', '#2ecc71', '#3498db', '#9b59b6', '#000000'],
        minDrawingSize: 3, // Minimum size for shapes to prevent accidental tiny objects
        debugLogging: false
    };

    init();

    // ----- INITIALIZATION -----
    function init() {
        setupMaxAnnotationId();
        setupAllImages();
    }

    // Finds highest annotation ID to prevent ID collisions when creating new annotations
    function setupMaxAnnotationId() {
        Object.values(annotationData.dataMap).forEach(annotations => {
            annotations.forEach(annotation => {
                if (annotation.id > maxAnnotationId)
                    maxAnnotationId = annotation.id;
            });
        });
    }

    // Converts all image elements with data-file-id into annotation-capable canvases
    function setupAllImages() {
        $('.image-holder[data-file-id]').each((index, imageHolder) => {
            const $imageHolder = $(imageHolder);
            const fileId = $imageHolder.data('fileId');
            const $image = $imageHolder.find('img').first();

            if ($image.length && fileId) {
                setupImageInstance(fileId, $image[0]);
            } else {
                console.warn(`Invalid image holder setup:`, {hasImage: $image.length > 0, hasFileId: !!fileId, element: imageHolder});
            }
        });
    }

    // Dynamically adds annotation support to newly inserted images
    function setupNewImage(imageHolder) {
        const $imageHolder = $(imageHolder);
        const fileId = $imageHolder.data('fileId');

        if (!fileId || !$imageHolder.find('img').length || imageInstances.has(fileId)) {
            return false;
        }

        setupImageInstance(fileId, $imageHolder.find('img')[0]);
        return true;
    }

    // Creates instance object and initializes canvas when image is ready
    function setupImageInstance(fileId, imageElement) {
        const instance = createInstanceObject(fileId, imageElement);

        const initializeInstance = () => {
            try {
                setupCanvas(instance);
                loadBackgroundImage(instance);
            } catch (error) {
                console.error(`Failed to initialize instance ${fileId}:`, error);
                instance.failed = true;
                instance.ready = false;
            }
        };

        // Handle image load
        if (imageElement.complete && imageElement.naturalWidth > 0) {
            initializeInstance();
        } else {
            $(imageElement)
                .one('load', initializeInstance)
                .one('error', () => {
                    console.error(`Failed to load image for canvas: ${fileId}`)
                    instance.failed = true;
                    instance.ready = false;
                });
        }
        imageInstances.set(fileId, instance);
    }

    // Factory for instance state containing canvas, annotations, and editor configuration
    function createInstanceObject(canvasId, imageElement) {
        return {
            // Core properties
            id: canvasId,
            image: imageElement,
            canvas: null,
            fabricCanvas: null,
            originalImage: null,
            backgroundImage: null,
            annotations: [],
            ready: false,
            failed: false,

            // Editor state
            editorEnabled: false,
            currentTool: 'select',
            currentColor: ANNOTATION_CONFIG.colors[0],
            strokeWidth: ANNOTATION_CONFIG.defaultStrokeWidth,

            // Drawing state
            isDrawing: false,
            currentDrawing: null,
            startPoint: null,

            // Event handlers
            toolbarClickHandler: null,

            // Performance tracking
            lastRenderTime: 0
        };
    }

    // ----- CANVAS SETUP -----
    // Replaces img element with Fabric.js canvas maintaining original dimensions
    function setupCanvas(instance) {
        const { image } = instance;
        const displayWidth = $(image).width();
        const displayHeight = $(image).height();

        if (!displayWidth || !displayHeight) {
            throw new Error(`Invalid image dimensions: ${displayWidth}x${displayHeight}`);
        }

        // Create a temporary canvas for Fabric to use
        const tempCanvasId = `temp-canvas-${instance.id}`;
        const $tempCanvas = $(`<canvas id="${tempCanvasId}"></canvas>`);

        // Style and position the canvas, then replace the image
        $tempCanvas.css({
            width: displayWidth + 'px',
            height: displayHeight + 'px',
            pointerEvents: 'none',
            zIndex: ANNOTATION_CONFIG.zIndex,
            background: 'transparent',
            backgroundColor: 'rgba(0, 0, 0, 0)'
        });

        // Replaces image with canvas
        $(image).replaceWith($tempCanvas);
        instance.originalImage = image;

        // Disable skewing for all objects by default
        fabric.Object.prototype.lockSkewingX = true;
        fabric.Object.prototype.lockSkewingY = true;

        // Creates Fabric canvas using the element we just created
        instance.fabricCanvas = new fabric.Canvas(tempCanvasId, {
            width: displayWidth,
            height: displayHeight,
            backgroundColor: 'transparent',
            selection: false,
            preserveObjectStacking: true,
            targetFindTolerance: 8,
            perPixelTargetFind: true,
            containerClass: 'canvas-container',
            renderOnAddRemove: false,
            skipTargetFind: false,
            imageSmoothingEnabled: true,
        });

        // Store reference to the canvas element Fabric created/is using
        instance.canvas = document.getElementById(tempCanvasId);

        disableCanvasInteractions(instance);
    }

    // Sets image as non-interactive canvas background and loads existing annotations
    function loadBackgroundImage(instance) {
        const { originalImage, fabricCanvas } = instance;

        fabric.Image.fromURL(originalImage.src, (fabricImg) => {
            try {
                const scale = Math.min(
                    fabricCanvas.width / fabricImg.width,
                    fabricCanvas.height / fabricImg.height
                );

                fabricImg.set({
                    scaleX: scale,
                    scaleY: scale,
                    left: (fabricCanvas.width - fabricImg.width * scale) / 2,
                    top: (fabricCanvas.height - fabricImg.height * scale) / 2,
                    selectable: false,
                    evented: false,
                    excludeFromExport: true,
                    isBackground: true
                });

                fabricCanvas.setBackgroundImage(fabricImg, () => {
                    fabricCanvas.renderAll();
                    instance.backgroundImage = fabricImg;
                    instance.ready = true;

                    if (annotationData.dataMap[instance.id]) {
                        loadAnnotations(instance.id, annotationData.dataMap[instance.id]);
                        if (ANNOTATION_CONFIG.debugLogging) console.log(`Canvas ${instance.id} ready - loaded ${annotationData.dataMap[instance.id].length} annotations`);
                    } else {
                        if (ANNOTATION_CONFIG.debugLogging) console.log(`Canvas ${instance.id} ready - no annotations to load`);
                    }
                });
            } catch (error) {
                console.error(`Failed to setup background image for ${instance.id}:`, error);
            }
        }, {
            crossOrigin: 'anonymous'
        });
    }

    // Fixes Fabric.js references after DOM manipulation (e.g., reordering)
    function refreshCanvasAfterDOMChange(fileId) {
        // e.g. images get re-arranged
        const instance = imageInstances.get(fileId);
        if (!instance || !instance.fabricCanvas) {
            console.warn(`Cannot refresh canvas for ${fileId} - no instance found`);
            return;
        }

        try {
            if (ANNOTATION_CONFIG.debugLogging) console.log(`Refreshing canvas for ${fileId} after DOM change`);
            instance.fabricCanvas.calcOffset(); // Force Fabric.js to recalculate its DOM references
            instance.fabricCanvas.renderAll();  // Re-render everything

            // If the canvas container was moved, update Fabric's references
            const canvasContainer = instance.canvas.closest('.canvas-container');
            if (canvasContainer) {
                instance.fabricCanvas.wrapperEl = canvasContainer;
                instance.fabricCanvas.lowerCanvasEl = canvasContainer.querySelector('.lower-canvas');
                instance.fabricCanvas.upperCanvasEl = canvasContainer.querySelector('.upper-canvas');
            }
            if (ANNOTATION_CONFIG.debugLogging) console.log(`Canvas refresh completed for ${fileId}`);
        } catch (error) {
            console.error(`Failed to refresh canvas for ${fileId}:`, error);
        }
    }

    function refreshAllCanvasesAfterDOMChange() {
        if (ANNOTATION_CONFIG.debugLogging) console.log('Refreshing all canvases after DOM manipulation...');
        imageInstances.forEach((instance, fileId) => {
            if (instance.ready && instance.fabricCanvas) {
                refreshCanvasAfterDOMChange(fileId);
            }
        });
    }

    // ----- STATE MANAGEMENT -----
    // Groups flat annotation array by `file_id` and ensures integer coordinates
    function createAnnotationDataMap(serverAnnotations) {
        const coordinateProperties = [
            'x', 'y', 'width', 'height',    // rectangle
            'cx', 'cy', 'r',    // circle
            'x1', 'y1', 'x2', 'y2'  // paths
        ];

        return serverAnnotations.reduce((result, serverAnnotation) => {
            const { id, file_id: fileId, type, color, angle, scaleX, scaleY, ...coordinates } = serverAnnotation;
            if (!result[fileId])
                result[fileId] = [];

            const transformedCoordinates = {};
            for (const property of coordinateProperties) {
                if (coordinates[property] !== undefined)
                    transformedCoordinates[property] = parseInt(coordinates[property]);
            }

            result[fileId].push({ id: parseInt(id), type, color, angle, scaleX, scaleY, ...transformedCoordinates });
            return result;
        }, {});
    }

    // Converts annotation data to Fabric.js object with proper canvas coordinates
    function createFabricObject(annotation, instance) {
        if (!instance.backgroundImage) return null;

        const dimensions = getImageDimensions(instance);
        const canvasCoords = naturalToCanvasCoords(annotation, dimensions);
        const commonProps = getFabricObjectProps(annotation);

        const fabricObjectCreators = {
            rectangle: () =>
                new fabric.Rect({
                    left: canvasCoords.x,
                    top: canvasCoords.y,
                    width: canvasCoords.width,
                    height: canvasCoords.height,
                    ...commonProps
                }),
            circle: () =>
                new fabric.Circle({
                    left: canvasCoords.cx - canvasCoords.r,
                    top: canvasCoords.cy - canvasCoords.r,
                    radius: canvasCoords.r,
                    ...commonProps
                }),
            line: () => createPathObject('line', canvasCoords, commonProps),
            arrow: () => createPathObject('arrow', canvasCoords, commonProps),
        };

        const creator = fabricObjectCreators[annotation.type];
        return creator ? creator() : null;
    }

    // Calculates and caches scale/offset between natural and display coordinates
    function getImageDimensions(instance) {
        // Cache dimensions on the instance to avoid recalculation
        if (!instance._cachedDimensions) {
            const naturalWidth = instance.originalImage.naturalWidth;
            const naturalHeight = instance.originalImage.naturalHeight;
            const renderedWidth = instance.fabricCanvas.width;
            const renderedHeight = instance.fabricCanvas.height;
            const scaleX = renderedWidth / naturalWidth;
            const scaleY = renderedHeight / naturalHeight;
            const { left: offsetX, top: offsetY } = instance.backgroundImage;

            instance._cachedDimensions = {
                natural: { width: naturalWidth, height: naturalHeight },
                rendered: { width: renderedWidth, height: renderedHeight },
                scale: { x: scaleX, y: scaleY },
                offset: { x: offsetX, y: offsetY }
            };
        }
        return instance._cachedDimensions;
    }

    // Converts stored coordinates to display coordinates accounting for image scaling
    function naturalToCanvasCoords(naturalCoords, dimensions) {
        const { scale, offset } = dimensions;
        return {
            // Rectangle
            x: naturalCoords.x !== undefined ? (naturalCoords.x * scale.x) + offset.x : undefined,
            y: naturalCoords.y !== undefined ? (naturalCoords.y * scale.y) + offset.y : undefined,
            width: naturalCoords.width ? naturalCoords.width * scale.x : undefined,
            height: naturalCoords.height ? naturalCoords.height * scale.y : undefined,

            // Circle
            cx: naturalCoords.cx !== undefined ? (naturalCoords.cx * scale.x) + offset.x : undefined,
            cy: naturalCoords.cy !== undefined ? (naturalCoords.cy * scale.y) + offset.y : undefined,
            r: naturalCoords.r ? naturalCoords.r * Math.min(scale.x, scale.y) : undefined,

            // Paths
            x1: naturalCoords.x1 !== undefined ? (naturalCoords.x1 * scale.x) + offset.x : undefined,
            y1: naturalCoords.y1 !== undefined ? (naturalCoords.y1 * scale.y) + offset.y : undefined,
            x2: naturalCoords.x2 !== undefined ? (naturalCoords.x2 * scale.x) + offset.x : undefined,
            y2: naturalCoords.y2 !== undefined ? (naturalCoords.y2 * scale.y) + offset.y : undefined
        };
    }

    // Converts display coordinates to storage format independent of display size
    function canvasToNaturalCoords(canvasCoords, dimensions) {
        const { scale, offset } = dimensions;
        return {
            // Rectangle
            x: canvasCoords.x !== undefined ? Math.round((canvasCoords.x - offset.x) / scale.x) : undefined,
            y: canvasCoords.y !== undefined ? Math.round((canvasCoords.y - offset.y) / scale.y) : undefined,
            width: canvasCoords.width ? Math.round(canvasCoords.width / scale.x) : undefined,
            height: canvasCoords.height ? Math.round(canvasCoords.height / scale.y) : undefined,

            // Circle
            cx: canvasCoords.cx !== undefined ? Math.round((canvasCoords.cx - offset.x) / scale.x) : undefined,
            cy: canvasCoords.cy !== undefined ? Math.round((canvasCoords.cy - offset.y) / scale.y) : undefined,
            r: canvasCoords.r ? Math.round(canvasCoords.r / Math.min(scale.x, scale.y)) : undefined,

            // Paths
            x1: canvasCoords.x1 !== undefined ? Math.round((canvasCoords.x1 - offset.x) / scale.x) : undefined,
            y1: canvasCoords.y1 !== undefined ? Math.round((canvasCoords.y1 - offset.y) / scale.y) : undefined,
            x2: canvasCoords.x2 !== undefined ? Math.round((canvasCoords.x2 - offset.x) / scale.x) : undefined,
            y2: canvasCoords.y2 !== undefined ? Math.round((canvasCoords.y2 - offset.y) / scale.y) : undefined
        };
    }

    function createPathObject(type, coords, props) {
        const { x1, y1, x2, y2 } = coords;

        const pathString = type === 'arrow'
            ? generateArrowPath(x1, y1, x2, y2)
            : generateLinePath(x1, y1, x2, y2);

        return new fabric.Path(pathString, {
            ...props,
            fill: '',  // Paths never have fill
            originX: 'center', originY: 'center',
            left: (x1 + x2) / 2,
            top: (y1 + y2) / 2,
            originalX1: x1, originalY1: y1, originalX2: x2, originalY2: y2
        });
    }

    function generateLinePath(startX, startY, endX, endY) {
        return `M ${startX} ${startY} L ${endX} ${endY}`;
    }

    function generateArrowPath(startX, startY, endX, endY) {
        // Don't draw arrow heads for zero-length lines (e.g. placing initial drawing)
        if (startX === endX && startY === endY) {
            return `M ${startX} ${startY} L ${endX} ${endY}`;
        }

        const dx = endX - startX;
        const dy = endY - startY;
        const angle = Math.atan2(dy, dx);
        const headlen = ANNOTATION_CONFIG.arrowHeadLength;

        // Calculate arrow head points
        const angle1 = angle - Math.PI / 6;
        const angle2 = angle + Math.PI / 6;
        const headX1 = endX - headlen * Math.cos(angle1);
        const headY1 = endY - headlen * Math.sin(angle1);
        const headX2 = endX - headlen * Math.cos(angle2);
        const headY2 = endY - headlen * Math.sin(angle2);

        return `M ${startX} ${startY} L ${endX} ${endY} M ${endX} ${endY} L ${headX1} ${headY1} M ${endX} ${endY} L ${headX2} ${headY2}`;
    }

    // Recreates path during drawing to update its shape
    function updatePathObjectForDrawing(instance, startX, startY, endX, endY, annotationType) {
        instance.fabricCanvas.remove(instance.currentDrawing);

        const commonProps = getFabricObjectProps(null, instance, annotationType, instance.currentDrawing.annotationId);
        instance.currentDrawing = createPathObject(annotationType, { x1: startX, y1: startY, x2: endX, y2: endY }, commonProps);

        instance.fabricCanvas.add(instance.currentDrawing);
    }

    function getFabricObjectProps(annotation = null, instance = null, annotationType = null, annotationId = null) {
        return {
            stroke: annotation?.color || instance?.currentColor,
            fill: 'transparent',
            strokeWidth: annotation?.strokeWidth || instance?.strokeWidth || ANNOTATION_CONFIG.defaultStrokeWidth,
            selectable: annotation?.selectable ?? false,
            evented: annotation?.evented ?? false,
            annotationId: annotationId || annotation.id,
            annotationType: annotationType || annotation.type,
            hasControls: true,
            hasBorders: true,
            cornerColor: '#3498db',
            borderColor: '#3498db',
            cornerSize: 8,
            transparentCorners: false,
            angle: annotation?.angle || 0,
            scaleX: annotation?.scaleX || 1,
            scaleY: annotation?.scaleY || 1,
            objectCaching: false,
            strokeUniform: true,
            noScaleCache: true
        };
    }

    function createAnnotationFromFabric(fabricObj, instance) {
        const dimensions = getImageDimensions(instance);
        const baseAnnotation = {
            id: fabricObj.annotationId,
            type: fabricObj.annotationType,
            color: fabricObj.stroke,
        };

        // Extract transform properties if non-default
        const transforms = {};
        if (fabricObj.angle) transforms.angle = Math.round(fabricObj.angle);
        if (fabricObj.scaleX !== 1) transforms.scaleX = Math.round(fabricObj.scaleX * 100) / 100;
        if (fabricObj.scaleY !== 1) transforms.scaleY = Math.round(fabricObj.scaleY * 100) / 100;

        let canvasCoords;
        switch (fabricObj.annotationType) {
            case 'rectangle':
                canvasCoords = {
                    x: fabricObj.left || 0,
                    y: fabricObj.top || 0,
                    width: fabricObj.width,
                    height: fabricObj.height
                };
                break;
            case 'circle':
                canvasCoords = {
                    cx: (fabricObj.left || 0) + fabricObj.radius,
                    cy: (fabricObj.top || 0) + fabricObj.radius,
                    r: fabricObj.radius
                };
                break;
            case 'line':
            case 'arrow':
                canvasCoords = {
                    x1: fabricObj.originalX1,
                    y1: fabricObj.originalY1,
                    x2: fabricObj.originalX2,
                    y2: fabricObj.originalY2
                };
                break;
        }

        const naturalCoords = canvasToNaturalCoords(canvasCoords, dimensions);
        return { ...baseAnnotation, ...naturalCoords, ...transforms };
    }

    // Batch renders all annotations to canvas
    function loadAnnotationsToFabric(instance) {
        const { fabricCanvas } = instance;
        const annotations = instance.annotations || annotationData.dataMap[instance.id] || [];

        fabricCanvas.renderOnAddRemove = false; // Batch operations for better performance

        // Clear existing annotations
        const objectsToRemove = fabricCanvas.getObjects().filter(obj => obj.annotationType);
        objectsToRemove.forEach(obj => fabricCanvas.remove(obj));

        annotations.forEach(annotation => {
            const fabricObj = createFabricObject(annotation, instance);
            if (fabricObj) {
                fabricCanvas.add(fabricObj);
            }
        });

        // Re-enable rendering and render once
        fabricCanvas.renderOnAddRemove = true;
        fabricCanvas.renderAll();
        if (ANNOTATION_CONFIG.debugLogging) console.log(`Loaded ${annotations.length} annotations to ${instance.id}`);
    }

    // Throttled sync of canvas state to data model
    function syncAnnotationData(instance, forceSync = false) {
        // Throttled sync to prevent excessive updates
        const now = Date.now();
        if (now - instance.lastRenderTime < 250 && !forceSync) return;
        instance.lastRenderTime = now;

        const { fabricCanvas } = instance;
        const updatedAnnotations = [];

        fabricCanvas.getObjects().forEach(obj => {
            if (obj.annotationType) {
                const annotation = createAnnotationFromFabric(obj, instance);
                if (annotation) {
                    updatedAnnotations.push(annotation);
                }
            }
        });

        instance.annotations = updatedAnnotations;

        if (updatedAnnotations.length > 0) {
            annotationData.dataMap[instance.id] = [...updatedAnnotations];
            annotationData.lastUpdated = Date.now();
            if (ANNOTATION_CONFIG.debugLogging) console.log(`Synced ${updatedAnnotations.length} annotations for ${instance.id}`);
        } else {
            if (annotationData.dataMap[instance.id]) {
                delete annotationData.dataMap[instance.id];
                annotationData.lastUpdated = Date.now();
                if (ANNOTATION_CONFIG.debugLogging) console.log(`Removed empty annotation data for ${instance.id}`);
            }
        }

    }

    function loadAnnotations(fileId, annotationData) {
        const instance = imageInstances.get(fileId);
        if (!instance) {
            console.error(`No instance found for canvas: ${fileId}`);
            return;
        }

        instance.annotations = Array.isArray(annotationData) ? annotationData : [annotationData];
        if (instance.ready && instance.fabricCanvas) {
            loadAnnotationsToFabric(instance);
        }

        if (ANNOTATION_CONFIG.debugLogging) console.log(`Loaded ${instance.annotations.length} annotations for ${fileId}`);
    }

    // ----- EDITOR FUNCTIONS -----
    function enableEditor(fileId, options = {}) {
        const { exclusive = false } = options;  // Set to true to disable all other editors

        const instance = imageInstances.get(fileId);
        if (!instance?.fabricCanvas || !instance.ready) {
            console.error(`Cannot enable editor for ${fileId} - instance not ready`);
            return;
        }

        // If exclusive mode, disable all other editors first
        if (exclusive) disableAllEditors({ excludeAnnotationIds: [fileId] });

        const $imageHolder = $(`.image-holder[data-file-id="${fileId}"]`);
        if (!$imageHolder.length) {
            console.error(`Cannot find image-holder for fileId: ${fileId}`);
            return;
        }

        const toolbar = $imageHolder.find('.floating-toolbar').first()[0];
        if (!toolbar) {
            console.warn(`No toolbar found for ${fileId}`);
            return;
        }

        // Enable editor state
        instance.editorEnabled = true;
        $imageHolder.attr('data-editor-enabled', 'true');
        $(toolbar).show();

        // Enable canvas interactions
        enableCanvasInteractions(instance);

        // Bind editor events
        bindEditorEvents(instance);

        // Update UI state
        updateToolbarState(fileId);
        updateDeleteButtonState(fileId);

        const annotationCount = instance.annotations.length;
        const exclusiveMsg = exclusive ? ' (exclusive mode - other editors disabled)' : '';
        if (ANNOTATION_CONFIG.debugLogging) console.log(`Editor enabled for ${fileId} with ${annotationCount} existing annotations${exclusiveMsg}`);
    }

    function disableEditor(fileId) {
        const instance = imageInstances.get(fileId);
        if (!instance?.fabricCanvas) return;

        const imageHolder = instance.canvas.closest('.image-holder');
        const toolbar = imageHolder.querySelector('.floating-toolbar');

        instance.editorEnabled = false;
        imageHolder.setAttribute('data-editor-enabled', 'false');
        if (toolbar) toolbar.style.display = 'none';

        disableCanvasInteractions(instance);
        resetDrawingState(instance);
        syncAnnotationData(instance, true);

        const disableEditorEvent = new CustomEvent('annotation-editor-disabled', { detail: { fileId }, bubbles: true });
        imageHolder.dispatchEvent(disableEditorEvent);
    }

    function getEnabledEditors() {
        const enabledEditors = [];
        imageInstances.forEach((instance, fileId) => {
            if (instance.editorEnabled) {
                enabledEditors.push(fileId);
            }
        });
        return enabledEditors;
    }

    function disableAllEditors(options = {}) {
        const { excludeAnnotationIds = [] } = options;

        const disabledEditors = [];
        imageInstances.forEach((instance, fileId) => {
            if (!excludeAnnotationIds.includes(fileId) && instance.editorEnabled) {
                disableEditor(fileId);
                disabledEditors.push(fileId);
            }
        });
        return disabledEditors;
    }

    function setCanvasInteractivity(instance, enabled) {
        const { fabricCanvas } = instance;

        // Set Fabric interactions
        fabricCanvas.selection = enabled;
        fabricCanvas.forEachObject(obj => {
            if (obj.annotationType) {
                obj.selectable = enabled;
                obj.evented = enabled;
            }
        });

        if (!enabled) {
            fabricCanvas.discardActiveObject();
        }

        // Set DOM interactions
        const container = instance.canvas.closest('.canvas-container');
        if (container) {
            const canvases = container.querySelectorAll('.lower-canvas, .upper-canvas');
            canvases.forEach(canvas => {
                canvas.style.pointerEvents = enabled ? 'auto' : 'none';
            });
        }

        fabricCanvas.renderAll();
        if (ANNOTATION_CONFIG.debugLogging) console.log(`${enabled ? 'Enabled' : 'Disabled'} canvas interactions for ${instance.id}`);
    }

    function enableCanvasInteractions(instance) {
        setCanvasInteractivity(instance, true);
    }

    function disableCanvasInteractions(instance) {
        setCanvasInteractivity(instance, false);
    }

    function resetDrawingState(instance) {
        instance.isDrawing = false;
        instance.currentDrawing = null;
        instance.startPoint = null;
    }

    // Sets up Fabric event handlers for selection, modification, and drawing
    function bindEditorEvents(instance) {
        const { fabricCanvas } = instance;
        fabricCanvas.off(); // Prevent multiple event bindings

        fabricCanvas.on('selection:created', () => updateDeleteButtonState(instance.id));
        fabricCanvas.on('selection:updated', () => updateDeleteButtonState(instance.id));
        fabricCanvas.on('selection:cleared', () => updateDeleteButtonState(instance.id));

        fabricCanvas.on('object:modified', (e) => {
            const target = e.target;
            if (target.type === 'activeSelection') {
                handleGroupModification(target, instance);
            } else {
                handleSingleModification(target, e.transform);
            }

            if (target.annotationType || target.type === 'activeSelection') {
                syncAnnotationData(instance);
            }
        });

        fabricCanvas.on('object:added', (e) => {
            if (e.target.annotationType)
                syncAnnotationData(instance);
        });
        fabricCanvas.on('object:removed', (e) => {
            if (e.target.annotationType)
                syncAnnotationData(instance);
        });

        // Drawing events
        fabricCanvas.on('mouse:down', (e) => handleFabricMouseDown(e, instance));
        fabricCanvas.on('mouse:move', (e) => handleFabricMouseMove(e, instance));
        fabricCanvas.on('mouse:up', (e) => handleFabricMouseUp(e, instance));

        // Toolbar events
        const imageHolder = instance.canvas.closest('.image-holder');
        if (!instance.toolbarClickHandler) {
            instance.toolbarClickHandler = (e) => handleToolbarClick(e, instance.id);
            imageHolder.addEventListener('click', instance.toolbarClickHandler);
        }
    }

    // ----- DRAWING FUNCTIONS -----
    function handleFabricMouseDown(e, instance) {
        if (instance.currentTool === 'select' || !instance.editorEnabled) return;

        const pointer = instance.fabricCanvas.getPointer(e.e);
        instance.isDrawing = true;
        instance.startPoint = pointer;

        disableCanvasInteractions(instance);
        createCurrentDrawing(instance, pointer);
    }

    function handleFabricMouseMove(e, instance) {
        if (!instance.isDrawing || !instance.currentDrawing) return;
        const pointer = instance.fabricCanvas.getPointer(e.e);
        updateCurrentDrawing(instance, pointer);
    }

    function handleFabricMouseUp(e, instance) {
        if (!instance.isDrawing) return;
        finishDrawing(instance);
    }

    // Initializes new annotation object at mouse position
    function createCurrentDrawing(instance, pointer) {
        const { x, y } = pointer;
        const annotationId = ++maxAnnotationId;
        const commonProps = getFabricObjectProps(null, instance, instance.currentTool, annotationId);
        // const commonProps = getFabricPropsForDrawing(instance, instance.currentTool, annotationId);

        const drawingCreators = {
            rectangle: () => new fabric.Rect({ left: x, top: y, width: 0, height: 0, ...commonProps }),
            circle: () => new fabric.Circle({ left: x, top: y, radius: 0, ...commonProps }),
            line: () => createPathObject('arrow', { x1: x, y1: y, x2: x, y2: y }, commonProps),
            arrow: () => createPathObject('arrow', { x1: x, y1: y, x2: x, y2: y }, commonProps),
        };

        const creator = drawingCreators[instance.currentTool];
        if (creator) {
            instance.currentDrawing = creator();
            instance.fabricCanvas.add(instance.currentDrawing);
        }
    }

    // Updates dimensions of annotation being drawn
    function updateCurrentDrawing(instance, pointer) {
        if (!instance.currentDrawing || !instance.startPoint) return;

        const { x, y } = pointer;
        const { x: startX, y: startY } = instance.startPoint;

        const updaters = {
            rectangle: () => {
                const width = x - startX;
                const height = y - startY;
                instance.currentDrawing.set({
                    left: Math.min(startX, x),
                    top: Math.min(startY, y),
                    width: Math.abs(width),
                    height: Math.abs(height)
                });
            },
            circle: () => {
                const radius = Math.sqrt(Math.pow(x - startX, 2) + Math.pow(y - startY, 2)) / 2;
                instance.currentDrawing.set({
                    left: startX - radius,
                    top: startY - radius,
                    radius: Math.max(radius, 1) // Prevent 0 radius
                });
            },
            line: () => updatePathObjectForDrawing(instance, startX, startY, x, y, 'line'),
            arrow: () => updatePathObjectForDrawing(instance, startX, startY, x, y, 'arrow')
        };

        const updater = updaters[instance.currentTool];
        if (updater) {
            updater();
            instance.fabricCanvas.renderAll();
        }
    }

    // Validates size, enables selection, and syncs new annotation
    function finishDrawing(instance) {
        if (!instance.currentDrawing) return;

        // Check minimum size to prevent accidental tiny objects
        const bounds = instance.currentDrawing.getBoundingRect();
        if (bounds.width < ANNOTATION_CONFIG.minDrawingSize && bounds.height < ANNOTATION_CONFIG.minDrawingSize) {
            instance.fabricCanvas.remove(instance.currentDrawing);
            resetDrawingState(instance);
            enableCanvasInteractions(instance);
            return;
        }

        instance.currentDrawing.set({
            selectable: true,
            evented: true
        });

        enableCanvasInteractions(instance);
        instance.fabricCanvas.setActiveObject(instance.currentDrawing);

        setTool(instance.id, 'select');
        resetDrawingState(instance);
        instance.fabricCanvas.renderAll();

        syncAnnotationData(instance);
    }

    function isPathObject(fabricObject) {
        return fabricObject.annotationType === 'line' || fabricObject.annotationType === 'arrow';
    }

    function handleSingleModification(fabricObj, transform) {
        // Only update coordinates if dragged (not rotated/scaled)
        if (isPathObject(fabricObj) && transform && transform.action === 'drag') {
            updatePathCoordinates(fabricObj);
        }
    }

    function handleGroupModification(activeSelection, instance) {
        const { fabricCanvas } = instance;
        const pathObjects = activeSelection.getObjects().filter(obj => isPathObject(obj) && obj.originalX1 !== undefined);

        if (pathObjects.length === 0) return;

        fabricCanvas.discardActiveObject(); // Temporarily discard selection to get accurate positions
        pathObjects.forEach(obj => updatePathCoordinates(obj));
        fabricCanvas.renderAll();   // Re-render for visual consistency
    }

    function updatePathCoordinates(pathObject) {
        // Get current and original centers
        const currentCenterX = pathObject.left;
        const currentCenterY = pathObject.top;
        const originalCenterX = (pathObject.originalX1 + pathObject.originalX2) / 2;
        const originalCenterY = (pathObject.originalY1 + pathObject.originalY2) / 2;

        // Calculate movement delta
        const deltaX = currentCenterX - originalCenterX;
        const deltaY = currentCenterY - originalCenterY;

        // Update stored coordinates
        pathObject.originalX1 += deltaX;
        pathObject.originalY1 += deltaY;
        pathObject.originalX2 += deltaX;
        pathObject.originalY2 += deltaY;
    }

    // ----- TOOL FUNCTIONS -----
    function handleToolbarClick(e, fileId) {
        const instance = imageInstances.get(fileId);
        if (!instance?.editorEnabled) return;

        const { target } = e;
        const actions = {
            'tool-icon': () => setTool(fileId, target.dataset.tool),
            'color-swatch': () => setColor(fileId, target.dataset.color),
            'delete-btn': () => deleteSelectedAnnotations(fileId)
        };

        const action = Object.keys(actions).find(className => target.classList.contains(className));
        if (action) actions[action]();
    }

    function setTool(fileId, tool) {
        const instance = imageInstances.get(fileId);
        if (!instance) return;

        instance.currentTool = tool;

        if (tool === 'select') {
            enableCanvasInteractions(instance);
        } else {
            instance.fabricCanvas.discardActiveObject();
        }

        updateToolbarState(fileId);
        updateDeleteButtonState(fileId);
    }

    function setColor(fileId, color) {
        const instance = imageInstances.get(fileId);
        if (!instance) return;

        instance.currentColor = color;

        const activeSelection = instance.fabricCanvas.getActiveObject();
        if (activeSelection) {
            if (activeSelection.type === 'activeSelection') {
                activeSelection.forEachObject(obj => {
                    if (obj.annotationType) obj.set('stroke', color);
                });
            } else if (activeSelection.annotationType) {
                activeSelection.set('stroke', color);
            }
            instance.fabricCanvas.renderAll();
            syncAnnotationData(instance);
        }

        updateToolbarState(fileId);
    }

    function updateToolbarState(fileId) {
        const instance = imageInstances.get(fileId);
        if (!instance) return;

        const toolbar = instance.canvas.closest('.image-holder')?.querySelector('.floating-toolbar');
        if (!toolbar) return;

        toolbar.querySelectorAll('.tool-icon').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.tool === instance.currentTool);
        });

        toolbar.querySelectorAll('.color-swatch').forEach(swatch => {
            swatch.classList.toggle('active', swatch.dataset.color === instance.currentColor);
        });
    }

    function updateDeleteButtonState(fileId) {
        const instance = imageInstances.get(fileId);
        if (!instance) return;

        const deleteBtn = instance.canvas.closest('.image-holder')?.querySelector('.delete-btn');
        if (!deleteBtn) return;

        const activeObject = instance.fabricCanvas.getActiveObject();
        const hasSelection = activeObject && (
            activeObject.annotationType ||
            (activeObject.type === 'activeSelection' && activeObject.size() > 0)
        );
        deleteBtn.disabled = !hasSelection;
    }

    function deleteSelectedAnnotations(fileId) {
        const instance = imageInstances.get(fileId);
        if (!instance) return;

        const activeObject = instance.fabricCanvas.getActiveObject();
        if (!activeObject) return;

        // Batch removal for better performance
        instance.fabricCanvas.renderOnAddRemove = false;

        if (activeObject.type === 'activeSelection') {
            const objectsToDelete = [];
            activeObject.forEachObject(obj => {
                if (obj.annotationType) objectsToDelete.push(obj);
            });
            objectsToDelete.forEach(obj => instance.fabricCanvas.remove(obj));
        } else if (activeObject.annotationType) {
            instance.fabricCanvas.remove(activeObject);
        }

        instance.fabricCanvas.discardActiveObject();
        instance.fabricCanvas.renderOnAddRemove = true;
        instance.fabricCanvas.renderAll();

        syncAnnotationData(instance);
        updateDeleteButtonState(fileId);
    }

    // Public API for external access
    let UI = window.UI || {};
    UI.AnnotationSystem = {
        getAnnotationData: () => annotationData,
        enableEditor,
        disableAllEditors,
        getEnabledEditors,
        refreshAllCanvasesAfterDOMChange,
        setupNewImage,
    };
});
