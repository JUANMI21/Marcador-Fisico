import * as THREE from 'three';
import { Compiler } from 'mindar-compiler';
import { MindARThree } from 'mindar-three';

// Elementos UI
const imageUpload = document.getElementById('image-upload');
const uiLayer = document.getElementById('ui-layer');
const controlsLayer = document.getElementById('controls-layer');
const progressContainer = document.getElementById('progress-container');
const progressFill = document.getElementById('progress-fill');
const hud = document.getElementById('hud');
const arStatusHud = document.getElementById('ar-status-hud');
const stopBtn = document.getElementById('stop-btn');
const restartBtn = document.getElementById('restart-btn');

// Fallback UI
const fallbackUi = document.getElementById('fallback-ui');
const downloadBtn = document.getElementById('download-btn');
const mindUpload = document.getElementById('mind-upload');

let mindARThree = null;
let compiledMindBlob = null;
let currentAnimationLoop = null;

// --- Funciones para Fondo y Segmentación ---
let bgRenderer, bgScene, bgCamera, bgSphere;
let segmentationCanvas, segmentationCtx, selfieSegmentation;

function initBackground() {
    const container = document.getElementById('bg-3d-container');
    bgScene = new THREE.Scene();
    bgCamera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.1, 1000);
    bgCamera.position.set(0, 0, 0.1);

    bgRenderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    bgRenderer.setSize(window.innerWidth, window.innerHeight);
    container.appendChild(bgRenderer.domElement);

    const textureLoader = new THREE.TextureLoader();
    textureLoader.load('Fondo.jpg', (texture) => {
        const geometry = new THREE.SphereGeometry(500, 60, 40);
        geometry.scale(-1, 1, 1); // Invertir para ver por dentro
        const material = new THREE.MeshBasicMaterial({ map: texture });
        bgSphere = new THREE.Mesh(geometry, material);
        bgScene.add(bgSphere);
    });

    window.addEventListener('resize', () => {
        bgCamera.aspect = window.innerWidth / window.innerHeight;
        bgCamera.updateProjectionMatrix();
        bgRenderer.setSize(window.innerWidth, window.innerHeight);
    });
}

function initSegmentation(videoElement) {
    segmentationCanvas = document.getElementById('segmentation-canvas');
    segmentationCtx = segmentationCanvas.getContext('2d');
    
    function resizeCanvas() {
        segmentationCanvas.width = window.innerWidth;
        segmentationCanvas.height = window.innerHeight;
    }
    window.addEventListener('resize', resizeCanvas);
    resizeCanvas();

    selfieSegmentation = new SelfieSegmentation({locateFile: (file) => {
        return `https://cdn.jsdelivr.net/npm/@mediapipe/selfie_segmentation/${file}`;
    }});
    selfieSegmentation.setOptions({
        modelSelection: 1, // 1 es para "landscape" (más rápido)
    });
    
    selfieSegmentation.onResults((results) => {
        segmentationCtx.save();
        segmentationCtx.clearRect(0, 0, segmentationCanvas.width, segmentationCanvas.height);

        const w = segmentationCanvas.width;
        const h = segmentationCanvas.height;
        const imgRatio = results.image.width / results.image.height;
        const canvasRatio = w / h;
        
        let drawW, drawH, drawX, drawY;

        // Simular object-fit: cover
        if (canvasRatio > imgRatio) {
            drawW = w;
            drawH = w / imgRatio;
            drawX = 0;
            drawY = (h - drawH) / 2;
        } else {
            drawW = h * imgRatio;
            drawH = h;
            drawX = (w - drawW) / 2;
            drawY = 0;
        }

        // 1. Dibujar máscara
        segmentationCtx.globalCompositeOperation = 'source-over';
        segmentationCtx.drawImage(results.segmentationMask, drawX, drawY, drawW, drawH);

        // 2. Dibujar imagen original solo donde está la máscara
        segmentationCtx.globalCompositeOperation = 'source-in';
        segmentationCtx.drawImage(results.image, drawX, drawY, drawW, drawH);

        segmentationCtx.restore();
    });

    let isProcessing = false;
    async function processVideo() {
        if (!mindARThree) return;
        if (!isProcessing && videoElement.readyState >= 2) {
            isProcessing = true;
            await selfieSegmentation.send({image: videoElement});
            isProcessing = false;
        }
        requestAnimationFrame(processVideo);
    }
    processVideo();
}
// ------------------------------------------

// Funciones de actualización de UI
const updateHUD = (msg) => { hud.innerText = msg; };
const updateARStatus = (msg) => { arStatusHud.innerText = msg; };

// 1. Manejo de subida de imagen
imageUpload.addEventListener('change', async (e) => {
    const file = e.target.files[0];
    if (!file) return;

    if (!['image/png', 'image/jpeg'].includes(file.type)) {
        updateHUD("Error: Sube un archivo PNG o JPEG.");
        return;
    }

    try {
        updateHUD("Cargando imagen...");
        const image = new Image();
        image.src = URL.createObjectURL(file);
        await image.decode();

        progressContainer.classList.remove('hidden');
        imageUpload.parentElement.classList.add('hidden');
        
        // 2. Compilar la imagen a target .mind
        const compiler = new Compiler();
        await compiler.compileImageTargets([image], (progress) => {
            const percent = Math.round(progress * 100);
            updateHUD(`Compilando target: ${percent}%`);
            progressFill.style.width = `${percent}%`;
        });

        updateHUD("Exportando datos...");
        const exportedData = await compiler.exportData();
        
        // 3. Crear Blob y URL
        compiledMindBlob = new Blob([exportedData], { type: 'application/octet-stream' });
        const blobUrl = URL.createObjectURL(compiledMindBlob);
        
        // Preparar botón de descarga en caso de fallback
        downloadBtn.onclick = () => downloadBlob(compiledMindBlob, "marcador.mind");

        // 4. Iniciar AR con el Blob
        startAR(blobUrl);

    } catch (error) {
        console.error(error);
        updateHUD("Error al compilar target.");
        fallbackUi.classList.remove('hidden');
    }
});

// Carga manual del archivo .mind (Fallback)
mindUpload.addEventListener('change', (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const blobUrl = URL.createObjectURL(file);
    startAR(blobUrl);
});

// Función auxiliar para descargar blob
function downloadBlob(blob, filename) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
}

// 5. Iniciar la experiencia AR
async function startAR(targetUrl) {
    try {
        updateHUD("Iniciando MindAR...");
        
        mindARThree = new MindARThree({
            container: document.querySelector('#ar-container'),
            imageTargetSrc: targetUrl,
            uiLoading: 'no',
            uiScanning: 'no',
            uiError: 'yes'
        });

        const { renderer, scene, camera } = mindARThree;

        // Configurar luces
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.6);
        scene.add(ambientLight);
        const directionalLight = new THREE.DirectionalLight(0xffffff, 0.8);
        directionalLight.position.set(0, 1, 1);
        scene.add(directionalLight);

        // Crear objeto 3D (TorusKnot)
        const geometry = new THREE.TorusKnotGeometry(0.3, 0.1, 100, 16);
        const material = new THREE.MeshStandardMaterial({ 
            color: 0x818cf8, 
            roughness: 0.2, 
            metalness: 0.8 
        });
        const torusKnot = new THREE.Mesh(geometry, material);

        // Anclar al target 0
        const anchor = mindARThree.addAnchor(0);
        anchor.group.add(torusKnot);

        // Eventos del marcador
        anchor.onTargetFound = () => { 
            updateARStatus("Marcador detectado"); 
            const blackScreen = document.getElementById('black-screen');
            blackScreen.classList.remove('hidden');
            // Timeout para permitir que el DOM aplique el display antes del fade-in
            setTimeout(() => {
                blackScreen.classList.add('visible');
            }, 50);
        };
        anchor.onTargetLost = () => { updateARStatus("Buscando marcador"); };

        updateHUD("Solicitando cámara...");
        
        await mindARThree.start();
        
        // --- Cambios Festivos ---
        // Hacer el fondo festivo y el video translúcido
        const videoElement = document.querySelector('#ar-container video');
        if (videoElement) {
            videoElement.classList.add('festive-video');
            
            // Iniciar la segmentación y el fondo 3D envolvente
            initBackground();
            initSegmentation(videoElement);
        }
        document.getElementById('ar-container').classList.add('festive-container');

        // Mostrar mensaje de ¡Felicidades!
        const festiveOverlay = document.getElementById('festive-overlay');
        festiveOverlay.classList.remove('hidden');

        // Lluvia de confetis y Fuegos Pirotécnicos
        if (window.confetti) {
            function randomInRange(min, max) {
                return Math.random() * (max - min) + min;
            }

            // 1. Fuegos Artificiales (Explosiones aleatorias en los lados)
            const fireworksInterval = setInterval(function() {
                const defaults = { startVelocity: 35, spread: 360, ticks: 80, zIndex: 1000 };
                
                // Explosión izquierda
                window.confetti({
                    ...defaults, 
                    particleCount: 60,
                    origin: { x: randomInRange(0.1, 0.4), y: Math.random() - 0.2 }
                });
                // Explosión derecha
                window.confetti({
                    ...defaults, 
                    particleCount: 60,
                    origin: { x: randomInRange(0.6, 0.9), y: Math.random() - 0.2 }
                });
            }, 800);

            // 2. Lluvia continua de confeti tradicional desde arriba
            const snowInterval = setInterval(function() {
                window.confetti({
                    particleCount: 15,
                    angle: 270, // Cayendo hacia abajo
                    spread: 120,
                    origin: { x: randomInRange(0, 1), y: -0.1 },
                    zIndex: 1000,
                    colors: ['#FFD700', '#FF8C00', '#FF1493', '#00BFFF', '#32CD32']
                });
            }, 250);

            // Detener la celebración después de 30 segundos
            setTimeout(() => {
                clearInterval(fireworksInterval);
                clearInterval(snowInterval);
            }, 30000);
        }
        // ------------------------

        // Ocultar UI inicial y mostrar controles AR
        uiLayer.classList.add('hidden');
        controlsLayer.classList.remove('hidden');
        updateARStatus("Buscando marcador");

        // Loop de animación
        const clock = new THREE.Clock();
        currentAnimationLoop = () => {
            const delta = clock.getDelta();
            torusKnot.rotation.x += delta;
            torusKnot.rotation.y += delta * 1.5;
            
            // Animar el fondo envolvente si existe
            if (bgSphere) {
                bgSphere.rotation.y += delta * 0.05;
            }
            if (bgRenderer && bgScene && bgCamera) {
                bgRenderer.render(bgScene, bgCamera);
            }

            renderer.render(scene, camera);
        };
        renderer.setAnimationLoop(currentAnimationLoop);

    } catch (error) {
        console.error("Error al iniciar AR:", error);
        updateHUD("Error: El navegador no soporta Blob URL o acceso denegado.");
        fallbackUi.classList.remove('hidden');
        progressContainer.classList.add('hidden');
    }
}

// 6. Detener la experiencia AR
stopBtn.addEventListener('click', () => {
    if (mindARThree) {
        mindARThree.stop();
        mindARThree.renderer.setAnimationLoop(null);
    }
    controlsLayer.classList.add('hidden');
    uiLayer.classList.remove('hidden');
    updateHUD("Cámara detenida.");
});

// Reiniciar flujo
restartBtn.addEventListener('click', () => {
    location.reload(); // Recarga limpia de la aplicación
});
