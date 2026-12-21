/**
 * Utility Functions
 * Global 'Utils' object to avoid namespace pollution
 */

const Utils = {
    escapeHTML: (value) => String(value ?? '').replace(/[&<>'"]/g, character => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    })[character]),

    // Format number to Thai Currency (e.g. 1,234.00)
    formatCurrency: (amount) => {
        return new Intl.NumberFormat('th-TH', {
            style: 'decimal',
            minimumFractionDigits: 0,
            maximumFractionDigits: 2
        }).format(Number.isFinite(Number(amount)) ? Math.round(Number(amount) * 100) / 100 : 0);
    },

    // Get current DateTime for UI
    getCurrentTime: () => {
        const now = new Date();
        return now.toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
    },

    // Generate simple ID
    generateId: () => {
        return Date.now().toString(36) + Math.random().toString(36).substr(2);
    },

    // Convert File to Base64 (with Resize)
    // Aggressive Resize for Sunmi V3 (Low Memory)
    fileToBase64: (file, maxWidth = 300) => {
        return new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.readAsDataURL(file);
            reader.onload = (e) => {
                const img = new Image();
                img.src = e.target.result;
                img.onload = () => {
                    const canvas = document.createElement('canvas');
                    let width = img.width;
                    let height = img.height;

                    if (width > maxWidth) {
                        height *= maxWidth / width;
                        width = maxWidth;
                    }

                    canvas.width = width;
                    canvas.height = height;
                    const ctx = canvas.getContext('2d');
                    ctx.drawImage(img, 0, 0, width, height);

                    // Compress to JPEG 60% to save space (Critical for Thermal Printer Buffer)
                    resolve(canvas.toDataURL('image/jpeg', 0.6));
                };
                img.onerror = error => reject(error);
            };
            reader.onerror = error => reject(error);
        });
    },

    // Calculate Time Ago (e.g. "5 mins ago")
    timeAgo: (timestamp) => {
        const seconds = Math.floor((new Date() - new Date(timestamp)) / 1000);
        let interval = seconds / 31536000;
        if (interval > 1) return Math.floor(interval) + " ปีที่แล้ว";
        interval = seconds / 2592000;
        if (interval > 1) return Math.floor(interval) + " เดือนที่แล้ว";
        interval = seconds / 86400;
        if (interval > 1) return Math.floor(interval) + " วันที่แล้ว";
        interval = seconds / 3600;
        if (interval > 1) return Math.floor(interval) + " ชม. ที่แล้ว";
        interval = seconds / 60;
        if (interval > 1) return Math.floor(interval) + " นาทีที่แล้ว";
        return Math.floor(seconds) + " วินาทีที่แล้ว";
    },

    // Toggle hidden class
    toggle: (id) => {
        const el = document.getElementById(id);
        if (el) el.classList.toggle('hidden');
    },

    isScannerTerminator: (key) => key === 'Enter' || key === 'Tab',
    isLikelyScannerInput: (value, elapsedMs) => {
        const code = String(value || '').trim();
        const validFormat = /^\d{6,18}$/.test(code) || /^[A-Za-z0-9-]{8,32}$/.test(code);
        return validFormat && Number(elapsedMs) <= Math.max(1400, code.length * 130);
    },

    resolveProductBarcode: (enteredValue, productId, existingInternalCode = '') => {
        const entered = String(enteredValue || '').trim();
        if (entered) return { barcode: entered, hasBarcode: true, internalCode: null };
        const internalCode = String(existingInternalCode || '').trim() || `INTERNAL-${productId}`;
        return { barcode: internalCode, hasBarcode: false, internalCode };
    },

    assignCategoryToProducts: (products, selectedIds, newGroup, updatedAt = Date.now()) => {
        const ids = new Set(selectedIds || []);
        let changed = 0;
        const updatedProducts = (products || []).map(product => {
            if (!ids.has(product.id)) return product;
            changed++;
            return { ...product, group: String(newGroup || ''), updatedAt };
        });
        return { products: updatedProducts, changed };
    },

    // New: Universal Image Compressor for existing Base64 strings
    compressImage: (base64, maxWidth = 200, quality = 0.5) => {
        return new Promise((resolve, reject) => {
            if (!base64 || typeof base64 !== 'string' || !base64.startsWith('data:image')) {
                return resolve(base64);
            }
            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                let width = img.width;
                let height = img.height;

                if (width > maxWidth) {
                    height *= maxWidth / width;
                    width = maxWidth;
                }

                canvas.width = width;
                canvas.height = height;
                const ctx = canvas.getContext('2d');
                ctx.drawImage(img, 0, 0, width, height);
                // Return even smaller JPEG
                resolve(canvas.toDataURL('image/jpeg', quality));
            };
            img.onerror = (e) => reject(e);
            img.src = base64;
        });
    }
};

if (typeof module !== 'undefined' && module.exports) module.exports = Utils;

