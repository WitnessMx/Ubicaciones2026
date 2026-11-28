/**
 * MÓDULO: DATOS (CORE)
 * Maneja credenciales, Supabase, IndexedDB y sincronización de registros.
 */

// ==========================================
// 1. CONFIGURACIÓN Y VARIABLES GLOBALES
// ==========================================
const SB_URL = "https://izbjauurioyavlpmbgzy.supabase.co"; 
const SB_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Iml6YmphdXVyaW95YXZscG1iZ3p5Iiwicm9sZSI6ImFub24iLCJpYXQiOjE3NzI0OTg1MDQsImV4cCI6MjA4ODA3NDUwNH0.XMWtUt6WKWE2I1GxUwVmbzXdEFv-IEnX7lkMB4LQSqI";
var supabaseClient; // Usamos var para asegurar que sea global
// FORZAR ASIGNACIÓN GLOBAL
window.supabaseClient = supabase.createClient(SB_URL, SB_KEY);

const DB_NAME = "GeoEquiposDB";
const DB_VERSION = 2;

let db;             // Conexión IndexedDB
let equipos = [];   // Array global de registros
var modoReubicacion = false; // Debe ser accesible por app.js y mapa.js
let selectedIndex = -1;
let selectedColor = 'gris';
let filtroActual = 'todos';
var tempNuevoEquipo = null; // Esta es la clave para los registros nuevos

// ==========================================
// 2. INICIALIZACIÓN DE BASE DE DATOS LOCAL
// ==========================================

/**
 * Abre y configura la base de datos local IndexedDB.
 */
function initDB() {
    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DB_NAME, DB_VERSION);

        request.onupgradeneeded = (e) => {
            const dbInstance = e.target.result;
            if (!dbInstance.objectStoreNames.contains("instrumentos")) {
                dbInstance.createObjectStore("instrumentos", { keyPath: "id" });
            }
            // NUEVO: Almacén para IDs pendientes de borrar
            if (!dbInstance.objectStoreNames.contains("eliminaciones_pendientes")) {
                dbInstance.createObjectStore("eliminaciones_pendientes", { keyPath: "id" });
            }
        };

        request.onsuccess = (e) => {
            db = e.target.result;
            console.log("IndexedDB: Conexión establecida.");
            resolve(db);
        };

        request.onerror = (e) => reject(e.target.error);
    });
}

// ==========================================
// 3. CARGA Y SINCRONIZACIÓN
// ==========================================

/**
 * Carga datos locales primero y luego intenta sincronizar con Supabase.
 */
async function cargarDatosLocales() {
    if (!db) return;

    // 1. Cargar lo que hay en el celular (IndexedDB) para mostrar algo rápido
    const tx = db.transaction("instrumentos", "readonly");
    const store = tx.objectStore("instrumentos");
    const req = store.getAll();

    req.onsuccess = async () => {
        equipos = req.result;
        renderLista(); // Mostramos lo que tenemos localmente primero

        // 2. Intentar traer lo de Supabase
        if (navigator.onLine && supabaseClient) {
            try {
                const { data: dataCloud, error } = await supabaseClient
                    .from('instrumentos')
                    .select('*');

                if (error) throw error;

                if (dataCloud) {
                    // ESTO ES PARA TI: Abre la consola (F12) y verás si llegan las fotos
                    console.log("DATOS RECIBIDOS DE SUPABASE:");
                    //console.table(dataCloud); 

                    const saveTx = db.transaction("instrumentos", "readwrite");
                    const saveStore = saveTx.objectStore("instrumentos");
                    
                    dataCloud.forEach(item => {
                        // Normalizamos nombres de columnas de Supabase a la App
                        const equipoNormalizado = {
                            id: item.id,
                            nombre: item.nombre,
                            fecha: item.fecha,
                            status: 'Sincronizado',
                            latitud: item.lat || item.latitud || 0,
                            longitud: item.lng || item.longitud || 0,
                            fotos_urls: item.fotos_urls || [], // <--- CLAVE: Si es null en Supabase, ponemos []
                            estatus_color: item.estatus_color || 'gris',
                            motivo: item.motivo || '',
                            fecha_vencimiento: item.fecha_vencimiento || '',
                            ubicacion: item.ubicacion || ''
                        };

                        saveStore.put(equipoNormalizado);
                    });

                    saveTx.oncomplete = () => {
                        // 3. Una vez guardado en IndexedDB, volvemos a leer para refrescar la pantalla
                        const finalReq = db.transaction("instrumentos", "readonly")
                                           .objectStore("instrumentos").getAll();
                        finalReq.onsuccess = () => {
                            equipos = finalReq.result;
                            console.log("App actualizada con datos de la nube.");
                            if (typeof renderLista === 'function') renderLista();
                            if (typeof renderMapa === 'function') renderMapa();
                            if (typeof actualizarContadores === 'function') actualizarContadores();
                        };
                    };
                }
            } catch (err) {
                console.error("Error al descargar de Supabase:", err);
            }
        }
    };
}

// === NUEVO: Convierte una imagen Base64 (guardada offline) a Blob para subirla a Supabase ===
function dataURLtoBlob(dataurl) {
    const arr = dataurl.split(',');
    const mimeMatch = arr[0].match(/:(.*?);/);
    const mime = mimeMatch ? mimeMatch[1] : 'image/jpeg';
    const bstr = atob(arr[1]);
    let n = bstr.length;
    const u8arr = new Uint8Array(n);
    while (n--) {
        u8arr[n] = bstr.charCodeAt(n);
    }
    return new Blob([u8arr], { type: mime });
}
// ============================================================================================
/**
- Función para subir un registro específico a la nube.
 */
async function sincronizarACloud(equipo) {
    if (!navigator.onLine || !supabaseClient) return;

    try {
        // === MODIFICADO: Detectar si hay fotos offline (Base64) y subirlas primero al bucket ===
        const fotosOriginales = Array.isArray(equipo.fotos_urls) ? equipo.fotos_urls : [];
        const fotosParaSubir = [];

        for (let i = 0; i < fotosOriginales.length; i++) {
            const foto = fotosOriginales[i];
            if (typeof foto === 'string' && foto.startsWith('data:image/')) {
                const blob = dataURLtoBlob(foto);
                const ext = blob.type.split('/')[1] || 'jpg';
                const fileName = `${equipo.id}_${Date.now()}_${i}.${ext}`;

                const { error: uploadError } = await supabaseClient
                    .storage
                    .from('fotos_equipos')
                    .upload(fileName, blob, {
                        cacheControl: '3600',
                        upsert: false
                    });

                if (uploadError) throw uploadError;

                const { data: { publicUrl } } = supabaseClient
                    .storage
                    .from('fotos_equipos')
                    .getPublicUrl(fileName);

                fotosParaSubir.push(publicUrl);
            } else if (foto) {
                fotosParaSubir.push(foto);
            }
        }

        // Actualizamos en memoria con las URLs limpias para no dejar Base64 pesado en IndexedDB
        equipo.fotos_urls = fotosParaSubir;
        // ========================================================================================

        const { error } = await supabaseClient.from('instrumentos').upsert({
            id: equipo.id,
            nombre: equipo.nombre,
            fecha: equipo.fecha,
            status: 'Sincronizado', 
            lat: equipo.latitud,
            lng: equipo.longitud,
            fotos_urls: fotosParaSubir, // Aquí se envían todas (viejas y nuevas ya como URL)
            estatus_color: equipo.estatus_color, 
            motivo: equipo.motivo,
            fecha_vencimiento: equipo.fecha_vencimiento,
            ubicacion: equipo.ubicacion || ''
        });

        if (error) throw error;

        // Actualizamos el objeto localmente a "Sincronizado"
        equipo.status = 'Sincronizado';
        const tx = db.transaction("instrumentos", "readwrite");
        tx.objectStore("instrumentos").put(equipo);
        
        console.log("Sincronización exitosa:", equipo.id);
        if (typeof actualizarContadores === 'function') actualizarContadores();
        if (typeof renderLista === 'function') renderLista();
    } catch (err) {
        console.error("Fallo al subir a Supabase:", err.message);
    }
}

// ==========================================
// 4. ARRANQUE DEL SISTEMA (LIFECYCLE)
// ==========================================

/**
 * Punto de entrada inicial para la carga de datos.
 */
async function inicializarAppDatos() {
    try {
        await initDB();
        await cargarDatosLocales();
        
        if (supabaseClient) {
            configurarRealtime();
        }

        // --- NUEVO: Detectar cuando el móvil recupera internet ---
        window.addEventListener('online', () => {
            console.log("¡Conexión recuperada! Sincronizando pendientes...");
            sincronizarPendientes();
        });

        // Intentar sincronizar apenas abra la app por si quedaron cosas ayer
        if (navigator.onLine) {
            sincronizarPendientes();
        }

        if (typeof verificarConexionSupabase === 'function') {
            verificarConexionSupabase();
        }
    } catch (err) {
        console.error("Fallo crítico al inicializar datos:", err);
    }
}

/**
 * Configura la escucha de cambios en tiempo real desde Supabase
 */
function configurarRealtime() {
    supabaseClient
        .channel('cambios-metrologia')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'instrumentos' }, async (payload) => {
            console.log('Cambio detectado en la nube:', payload);
            
            const tx = db.transaction("instrumentos", "readwrite");
            const store = tx.objectStore("instrumentos");

            if (payload.eventType === 'DELETE') {
                // 1. Borrar de la memoria (array global)
                equipos = equipos.filter(eq => eq.id !== payload.old.id);
                // 2. Borrar de IndexedDB
                store.delete(payload.old.id);
            } 
            else if (payload.eventType === 'INSERT' || payload.eventType === 'UPDATE') {
                // Normalizamos el objeto que viene de la nube
                const item = payload.new;
                const eqNormalizado = {
                    id: item.id,
                    nombre: item.nombre,
                    fecha: item.fecha,
                    status: 'Sincronizado',
                    latitud: item.lat || item.latitud || 0,
                    longitud: item.lng || item.longitud || 0,
                    fotos_urls: item.fotos_urls || [],
                    estatus_color: item.estatus_color || 'gris',
                    motivo: item.motivo || '',
                    fecha_vencimiento: item.fecha_vencimiento || '',
                    ubicacion: item.ubicacion || ''
                };

                // 1. Actualizar memoria
                const index = equipos.findIndex(eq => eq.id === eqNormalizado.id);
                if (index !== -1) equipos[index] = eqNormalizado;
                else equipos.push(eqNormalizado);

                // 2. Actualizar IndexedDB
                store.put(eqNormalizado);
            }

            tx.oncomplete = () => {
                // 3. Refrescar la pantalla
                if (typeof renderLista === 'function') renderLista();
                if (typeof renderMapa === 'function') renderMapa();
                if (typeof actualizarContadores === 'function') actualizarContadores();
            };
        })
        .subscribe();
}
/**
 * Elimina un registro de IndexedDB y Supabase.
 */
async function borrarRegistro(id) {
    if (!db) return;
    
    // 1. Borrar de la memoria local y UI inmediatamente
    equipos = equipos.filter(e => e.id !== id);
    if (typeof renderLista === 'function') renderLista();
    if (typeof renderMapa === 'function') renderMapa();
    closeAllPanels();

    // 2. Borrar del almacén principal de IndexedDB
    const tx = db.transaction(["instrumentos", "eliminaciones_pendientes"], "readwrite");
    tx.objectStore("instrumentos").delete(id);
    
    // 3. ¿Hay internet?
    if (navigator.onLine && supabaseClient) {
        await supabaseClient.from('instrumentos').delete().eq('id', id);
    } else {
        // Si NO hay internet, anotamos el ID para borrarlo luego
        console.log("Modo Offline: Guardando eliminación pendiente para ID:", id);
        tx.objectStore("eliminaciones_pendientes").put({ id: id });
    }
}

/**
 * Guarda o actualiza un registro en local y prepara sincronización.
 */
function guardarEnLocal(equipo) {
    if (!db) return;
    
    const transaction = db.transaction(["instrumentos"], "readwrite");
    const store = transaction.objectStore("instrumentos");
    
    // Cambiamos el estatus a Pendiente para que el usuario sepa que aún no llega a la nube
    // (A menos que la función que la llame ya lo haya marcado como Sincronizado)
    if (!equipo.status) equipo.status = 'Pendiente';

    const request = store.put(equipo);

    request.onsuccess = () => {
        // Actualizar el array en memoria
        const index = equipos.findIndex(e => e.id === equipo.id);
        if (index !== -1) {
            equipos[index] = { ...equipo }; // Copia profunda para evitar referencias
        } else {
            equipos.push(equipo);
        }
        
        console.log("Local storage actualizado para:", equipo.id);
        if (typeof actualizarContadores === 'function') actualizarContadores();
    };
    
    request.onerror = (e) => console.error("Error al guardar en IndexedDB", e);
}

/**
 * Busca registros locales con estatus 'Pendiente' y los sube a la nube.
 */
async function sincronizarPendientes() {
    if (!navigator.onLine || !db || !supabaseClient) return;

    // --- PARTE A: PROCESAR ELIMINACIONES ---
    const txDel = db.transaction("eliminaciones_pendientes", "readwrite");
    const storeDel = txDel.objectStore("eliminaciones_pendientes");
    const reqDel = storeDel.getAll();

    reqDel.onsuccess = async () => {
        const porBorrar = reqDel.result;
        for (const item of porBorrar) {
            const { error } = await supabaseClient.from('instrumentos').delete().eq('id', item.id);
            if (!error) {
                // Si se borró con éxito en la nube, lo quitamos de la lista negra local
                const txClean = db.transaction("eliminaciones_pendientes", "readwrite");
                txClean.objectStore("eliminaciones_pendientes").delete(item.id);
                console.log("Eliminación sincronizada con éxito:", item.id);
            }
        }
    };

    // --- PARTE B: PROCESAR NUEVOS / ACTUALIZADOS (Lo que ya tenías) ---
    const tx = db.transaction("instrumentos", "readonly");
    const store = tx.objectStore("instrumentos");
    const req = store.getAll();

    req.onsuccess = async () => {
        const pendientes = req.result.filter(eq => eq.status === 'Pendiente');
        for (const equipo of pendientes) {
            await sincronizarACloud(equipo);
        }
    };
}