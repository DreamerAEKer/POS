/**
 * Main Application Logic
 */

const App = {
    state: {
        cart: [],
        activeBill: null, // Track currently active restored bill
        currentView: 'pos', // 'pos', 'stock', 'suppliers', 'settings'
        products: [],
        searchQuery: '',
        cartCloseTimer: null, // For auto-closing mobile cart
        salesFilter: 'today', // 'today', '7days', '30days', 'all'
        salesTab: 'bills', // 'bills', 'top', 'categories'
        stockTab: 'all', // 'all', 'low', 'new', 'groups'
        stockBulkMode: false,
        selectedStockProductIds: [],
        stockSort: (() => {
            try {
                const saved = JSON.parse(localStorage.getItem('pos_stock_sort_pref') || 'null');
                if (saved && saved.column && saved.direction) return saved;
            } catch (_) {}
            return { column: 'name', direction: 'asc' };
        })(),
        stockAuditFilter: (() => {
            try { return localStorage.getItem('pos_stock_audit_filter') || 'all'; } catch (_) { return 'all'; }
        })(),
        priceListGroup: 'ALL',
        priceListSearch: '',
        priceListLayout: (() => {
            try { return localStorage.getItem('pos_price_list_layout') || 'grid'; } catch (_) { return 'grid'; }
        })(),
        priceListIndex: 0,
        salesReport: {
            startDate: new Date().toISOString().split('T')[0], // Default Today
            endDate: new Date().toISOString().split('T')[0]
        },
        cameraScanner: { stream: null, detector: null, reader: null, zxingMultiReader: null, _canvasRot: null, _ctxRot: null, _canvasNorm: null, _ctxNorm: null, active: false, detecting: false, detectingNow: false, detectionTimer: null, lastDetectionAt: 0, facingEnvironment: true, torchOn: false, lastCode: null, lastAt: 0 },
        priceCheckWakeLock: null,
        priceCheckCart: [],
        voiceListening: false,
        voiceTranscript: ''
    },

    elements: {
        viewContainer: document.getElementById('view-container'),
        cartItemsContainer: document.getElementById('cart-items-container'),
        cartTotal: document.getElementById('cart-total'),
        parkedCount: document.getElementById('parked-count'),
        globalSearch: document.getElementById('global-search'),
        clock: document.getElementById('clock'),
        receiptArea: document.getElementById('receipt-print-area')
    },

    init: async () => {
        try {
            App.checkForAppUpdate();
            // Initialize DB (load from localforage to cache)
            await DB.init();

            // Firebase Auth Setup
            DB.onAuthStateChanged(async (user) => {
                const overlay = document.getElementById('modal-overlay');
                const loginModal = document.getElementById('login-modal');
                if (user) {
                    console.log("User logged in:", user.email);
                    App.renderUserSession(user, 'syncing');
                    if (loginModal && !loginModal.classList.contains('hidden')) {
                        overlay.classList.add('hidden');
                        loginModal.classList.add('hidden');
                    }
                    
                    // Role Enforcement
                    const navApprovals = document.getElementById('nav-approvals');
                    const navApprovalsMobile = document.getElementById('nav-approvals-mobile');
                    const navSettings = document.getElementById('nav-settings');
                    const navSettingsMobile = document.getElementById('nav-settings-mobile');
                    const navSales = document.querySelector('.nav-item[data-view="sales"]');
                    
                    if (DB.userRole === 'admin') {
                        if (navApprovals) navApprovals.style.display = 'flex';
                        if (navApprovalsMobile) navApprovalsMobile.style.display = 'flex';
                        if (navSettings) navSettings.style.display = 'flex';
                        if (navSettingsMobile) navSettingsMobile.style.display = 'flex';
                        if (navSales) navSales.style.display = 'flex';
                    } else {
                        if (navApprovals) navApprovals.style.display = 'none';
                        if (navApprovalsMobile) navApprovalsMobile.style.display = 'none';
                        if (navSettings) navSettings.style.display = 'none';
                        if (navSettingsMobile) navSettingsMobile.style.display = 'none';
                        if (navSales) navSales.style.display = 'none';
                        
                        // If staff is on a restricted view, boot them to pos
                        if (['settings', 'sales', 'approvals'].includes(App.state.currentView)) {
                            document.querySelector('.nav-item[data-view="pos"]').click();
                        }
                    }
                    
                    // Optional: Update User display in main app if we add it later
                    
                    await DB.syncSharedSettingsFromFirebase();
                    await DB.syncStocksFromFirebase();
                    await DB.migrateLegacyOperations();
                    DB.startOperationsRealtimeSync(() => {
                        if (['customers', 'tables'].includes(App.state.currentView)) {
                            App.renderView(App.state.currentView);
                        }
                    });
                    App.state.products = DB.getProducts();
                    App.renderUserSession(user, 'synced');
                    App.renderView(App.state.currentView); // Refresh view based on role and cloud stock
                } else {
                    console.log("User logged out");
                    App.renderUserSession(null);
                    DB.stopOperationsRealtimeSync();
                    if (overlay && loginModal) {
                        overlay.classList.remove('hidden');
                        loginModal.classList.remove('hidden');
                    }
                }
            });

            const btnLogin = document.getElementById('btn-login-submit');
            const loginEmailInput = document.getElementById('login-email');
            const loginPassInput = document.getElementById('login-password');
            if (btnLogin) {
                btnLogin.addEventListener('click', async () => {
                    const email = loginEmailInput.value;
                    const pass = loginPassInput.value;
                    const errDiv = document.getElementById('login-error');
                    errDiv.style.display = 'none';
                    
                    const res = await DB.login(email, pass);
                    if (!res.success) {
                        errDiv.textContent = 'ล็อกอินล้มเหลว: ' + res.message;
                        errDiv.style.display = 'block';
                    }
                });
                loginEmailInput?.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        if (loginPassInput && !loginPassInput.value) {
                            loginPassInput.focus();
                        } else {
                            btnLogin.click();
                        }
                    }
                });
                loginPassInput?.addEventListener('keydown', (e) => {
                    if (e.key === 'Enter') {
                        e.preventDefault();
                        btnLogin.click();
                    }
                });
            }
            document.getElementById('btn-forgot-password')?.addEventListener('click', App.requestPasswordReset);

            // Load Data
            App.state.products = DB.getProducts();

            // Restore Auto-cart if exists
            const autoCartState = DB.getAutoCart();
            if (autoCartState && autoCartState.cart && autoCartState.cart.length > 0) {
                App.state.cart = autoCartState.cart;
                App.state.activeBill = autoCartState.activeBill || null;
                App.state.editingBillId = autoCartState.editingBillId || null;
                App.state.editingSaleDate = autoCartState.editingSaleDate || null;
            }

            App.updateParkedBadge();

            // Setup Event Listeners
            App.setupNavigation();
            App.setupGlobalInput();
            App.setupCartActions();
            App.setupCameraScanner();
            App.setupScannerPriceCheckMode();
            App.setupSpeechSynthesis();

            // Initial Render
            App.renderView('pos');
            App.startClock();

            // Set Global Version Display
            const versionEl = document.getElementById('app-version-display');
            if (versionEl) versionEl.textContent = 'v' + App.VERSION;

            // The local sales screen is ready. Network services start afterwards
            // so a slow mobile connection cannot delay first use of the POS.
            App.loadFirebaseSdkInBackground();
            App.preloadScannerFallback();

            console.log('App Initialized Successfully');
        } catch (e) {
            console.error('App Init Error:', e);
            await App.alert('ระบบเกิดข้อผิดพลาด: ' + e.message);
        }
    },

    startClock: () => {
        const update = () => {
            App.elements.clock.textContent = Utils.getCurrentTime();
        };
        update();
        setInterval(update, 1000);

        setInterval(() => {
            if (App.checkDeliveryAlerts) App.checkDeliveryAlerts();
        }, 30000); // Check deliveries every 30 seconds
    },

    // --- Navigation & Views ---
    setupNavigation: () => {
        const allNavItems = document.querySelectorAll('.nav-item');
        allNavItems.forEach(item => {
            item.addEventListener('click', (e) => {
                const view = item.dataset.view;

                // 1. Settings View (Protected)
                if (view === 'settings') {
                    App.checkPin(() => {
                        App.setActiveNav(view);
                        App.renderView(view);
                    });
                }
                // 2. Normal Views
                else if (view) {
                    App.closeModals(); // Fix: Close any open popups (like Stock Add/Edit) when changing views
                    App.setActiveNav(view);
                    App.renderView(view);
                }
                // 3. Special Buttons
                else if (item.id === 'btn-check-price') {
                    App.showPriceCheckModal();
                } else if (item.id === 'btn-parked-mobile') {
                    App.showParkedCartsModal();
                }
            });
        });


    },

    openParkedModalFromNav: (e) => {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }
        // 1. Close ALL Overlays/Drawers
        App.closeModals();
        if (App.toggleMobileCart) App.toggleMobileCart(false);

        // 2. Open Target Modal
        setTimeout(() => {
            App.showParkedCartsModal();
        }, 50);
    },

    setActiveNav: (viewName) => {
        document.querySelectorAll('.nav-item').forEach(n => {
            n.classList.remove('active');
            if (n.dataset.view === viewName) n.classList.add('active');
        });
    },

    // --- Security Logic ---
    // --- Security Logic ---
    // --- Security Logic ---
    checkPin: (onSuccess) => {
        // Force close other modals first to prevent overlap
        App.closeModals();

        const modal = document.getElementById('security-modal');
        const overlay = document.getElementById('modal-overlay');
        const input = document.getElementById('security-pin-input');
        const confirmBtn = document.getElementById('btn-security-confirm');

        // Reset UI
        input.value = '';
        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');

        // Slight delay to ensure focus works after transition
        setTimeout(() => input.focus(), 100);

        // Core Logic
        const submitPin = async () => {
            if (DB.validatePin(input.value)) {
                App.closeModals();

                // Cleanup to prevent memory leaks/double-firing
                confirmBtn.onclick = null;
                input.onkeydown = null;

                onSuccess();
            } else {
                await App.alert('รหัสผ่านไม่ถูกต้อง!');
                input.value = '';
                input.focus();
            }
        };

        // Bind Events (Direct assignment is safer here than adding/removing listeners)
        confirmBtn.onclick = submitPin;

        // Enter Key Support
        input.onkeydown = (e) => {
            if (e.key === 'Enter') submitPin();
        };
    },

    renderView: (viewName) => {
        App.state.currentView = viewName;
        document.body.classList.toggle('is-pos-view', viewName === 'pos');
        App.state.products = DB.getProducts(); // Refresh data
        const container = App.elements.viewContainer;
        container.innerHTML = '';

        if (viewName === 'pos') {
            App.renderPOSView(container);
            App.renderCart();
        } else if (viewName === 'stock') {
            App.renderStockView(container);
        } else if (viewName === 'suppliers') {
            App.renderSupplierView(container);
        } else if (viewName === 'settings') {
            if (DB.userRole !== 'admin') { App.alert('คุณไม่มีสิทธิ์เข้าถึงเมนูนี้'); return; }
            App.renderSettingsView(container);
        } else if (viewName === 'sales') {
            if (DB.userRole !== 'admin') { App.alert('คุณไม่มีสิทธิ์เข้าถึงเมนูนี้'); return; }
            App.renderSalesView(container);
        } else if (viewName === 'approvals') {
            if (DB.userRole !== 'admin') { App.alert('คุณไม่มีสิทธิ์เข้าถึงเมนูนี้'); return; }
            App.renderApprovalsView(container);
        } else if (viewName === 'tables') {
            App.renderTablesView(container);
        } else if (viewName === 'customers') {
            App.renderCustomersView(container);
        } else if (viewName === 'price-list') {
            App.renderPriceListView(container);
        }
    },

    escapeHtml: (value = '') => String(value).replace(/[&<>'"]/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;'
    })[char]),

    renderCustomersView: (container) => {
        const customers = DB.getCustomers();
        const orders = DB.getOrders();
        const query = String(App.state.customerSearch || '').trim().toLowerCase();
        const filtered = customers.filter(customer => {
            const haystack = [customer.name, customer.phone, customer.alias, customer.route, customer.address]
                .join(' ').toLowerCase();
            return !query || haystack.includes(query);
        });
        const unpaidOrders = orders.filter(order => !['paid', 'cancelled'].includes(order.paymentStatus)).length;
        container.innerHTML = `
            <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:10px; margin-bottom:15px;">
                <div>
                    <h2 style="margin:0;">ลูกค้าและประวัติออเดอร์</h2>
                    <div style="font-size:13px; color:#666;">${customers.length} ราย · รอชำระ ${unpaidOrders} ออเดอร์ · ซิงค์ผ่าน Firebase</div>
                </div>
                <div style="display:flex; gap:8px;">
                    <button class="secondary-btn" onclick="App.renderView('tables')">กลับหน้าโต๊ะ/ส่ง</button>
                    <button class="primary-btn" onclick="App.openCustomerEditor()">+ เพิ่มลูกค้า</button>
                </div>
            </div>
            <input type="search" value="${App.escapeHtml(App.state.customerSearch || '')}" placeholder="ค้นหาชื่อ เบอร์โทร ชื่อเรียก หรือเส้นทาง..."
                oninput="App.state.customerSearch=this.value; App.renderCustomersView(App.elements.viewContainer)"
                style="width:100%; padding:12px 14px; font-size:17px; border:1px solid #ccc; border-radius:12px; margin-bottom:12px;">
            <div style="display:grid; grid-template-columns:repeat(auto-fit,minmax(260px,1fr)); gap:10px;">
                ${filtered.map(customer => {
                    const history = orders.filter(order => order.customerId === customer.id ||
                        (customer.phone && order.customerSnapshot && DB.normalizePhone(order.customerSnapshot.phone) === customer.phone));
                    const spent = history.filter(order => order.paymentStatus === 'paid').reduce((sum, order) => sum + Number(order.total || 0), 0);
                    const due = history.filter(order => !['paid', 'cancelled'].includes(order.paymentStatus)).reduce((sum, order) => sum + Number(order.total || 0), 0);
                    return `<button type="button" onclick="App.showCustomerHistory('${App.escapeHtml(customer.id)}')" style="text-align:left; background:white; border:1px solid #ddd; border-radius:12px; padding:14px; cursor:pointer;">
                        <div style="font-size:18px; font-weight:bold;">${App.escapeHtml(customer.name || 'ไม่ระบุชื่อ')}</div>
                        <div style="color:#555; margin-top:3px;">${App.escapeHtml(customer.phone || 'ไม่มีเบอร์โทร')}</div>
                        <div style="font-size:13px; color:#777; margin-top:5px;">${App.escapeHtml(customer.route || customer.alias || customer.address || '')}</div>
                        <div style="display:flex; justify-content:space-between; margin-top:10px; font-size:13px;"><span>${history.length} ออเดอร์ · ซื้อแล้ว ${Utils.formatCurrency(spent)}</span><span style="color:${due ? '#d32f2f' : '#2e7d32'};">ค้าง ${Utils.formatCurrency(due)}</span></div>
                    </button>`;
                }).join('') || '<div style="padding:30px; text-align:center; color:#888;">ยังไม่พบข้อมูลลูกค้า</div>'}
            </div>`;
    },

    openCustomerEditor: (customerId = null) => {
        const customer = customerId ? DB.getCustomers().find(item => item.id === customerId) : null;
        App.closeModals();
        const modal = document.getElementById('price-check-modal');
        modal.innerHTML = `<h3>${customer ? 'แก้ไขลูกค้า' : 'เพิ่มลูกค้า'}</h3>
            <label>ชื่อลูกค้า *</label><input id="customer-name" value="${App.escapeHtml(customer?.name || '')}" style="width:100%;padding:10px;margin:5px 0 10px;">
            <label>เบอร์โทร</label><input id="customer-phone" inputmode="tel" value="${App.escapeHtml(customer?.phone || '')}" style="width:100%;padding:10px;margin:5px 0 10px;">
            <label>ชื่อเรียก / จุดสังเกต</label><input id="customer-alias" value="${App.escapeHtml(customer?.alias || '')}" style="width:100%;padding:10px;margin:5px 0 10px;">
            <label>เส้นทางจัดส่ง</label><input id="customer-route" value="${App.escapeHtml(customer?.route || '')}" placeholder="เช่น สายตลาด-วัด" style="width:100%;padding:10px;margin:5px 0 10px;">
            <label>ที่อยู่ / หมายเหตุ</label><textarea id="customer-address" style="width:100%;padding:10px;margin:5px 0 10px;min-height:70px;">${App.escapeHtml(customer?.address || '')}</textarea>
            <label style="display:flex;align-items:center;gap:8px;margin:5px 0 15px;"><input id="customer-credit" type="checkbox" ${customer?.allowCredit ? 'checked' : ''}> อนุญาตให้ค้างชำระ</label>
            <div style="display:flex;gap:8px;"><button class="secondary-btn" onclick="App.closeModals()" style="flex:1;">ยกเลิก</button><button class="primary-btn" onclick="App.saveCustomerEditor('${App.escapeHtml(customer?.id || '')}')" style="flex:2;">บันทึกและซิงค์</button></div>`;
        document.getElementById('modal-overlay').classList.remove('hidden');
        modal.classList.remove('hidden');
        setTimeout(() => document.getElementById('customer-name')?.focus(), 50);
    },

    saveCustomerEditor: async (customerId) => {
        const name = document.getElementById('customer-name').value.trim();
        if (!name) return App.alert('กรุณาระบุชื่อลูกค้า');
        await DB.saveCustomer({
            id: customerId || undefined,
            name,
            phone: document.getElementById('customer-phone').value,
            alias: document.getElementById('customer-alias').value.trim(),
            route: document.getElementById('customer-route').value.trim(),
            address: document.getElementById('customer-address').value.trim(),
            allowCredit: document.getElementById('customer-credit').checked,
            createdAt: customerId ? (DB.getCustomers().find(item => item.id === customerId)?.createdAt || Date.now()) : Date.now()
        });
        App.closeModals();
        App.renderView('customers');
    },

    showCustomerHistory: (customerId) => {
        const customer = DB.getCustomers().find(item => item.id === customerId);
        if (!customer) return;
        const orders = DB.getOrders().filter(order => order.customerId === customerId ||
            (customer.phone && order.customerSnapshot && DB.normalizePhone(order.customerSnapshot.phone) === customer.phone));
        App.closeModals();
        const modal = document.getElementById('price-check-modal');
        modal.innerHTML = `<div style="display:flex;justify-content:space-between;align-items:start;gap:8px;"><div><h3 style="margin:0;">${App.escapeHtml(customer.name)}</h3><div>${App.escapeHtml(customer.phone || '')}</div></div><button class="icon-btn" onclick="App.closeModals()"><span class="material-symbols-rounded">close</span></button></div>
            <button class="secondary-btn" onclick="App.openCustomerEditor('${App.escapeHtml(customer.id)}')" style="margin:12px 0;">แก้ไขข้อมูลลูกค้า</button>
            <div style="max-height:55vh;overflow:auto;">${orders.map(order => `<div style="border-top:1px solid #eee;padding:10px 0;"><b>${App.escapeHtml(order.orderType || 'order')} · ${Utils.formatCurrency(order.total || 0)}</b><div style="font-size:13px;color:#666;">${new Date(order.createdAt || order.updatedAt).toLocaleString('th-TH')} · งาน: ${App.escapeHtml(order.fulfillmentStatus || '-')} · ชำระ: ${App.escapeHtml(order.paymentStatus || '-')} ${order.paymentMethod ? '· ' + App.escapeHtml(order.paymentMethod) : ''}</div></div>`).join('') || '<p style="color:#888;">ยังไม่มีประวัติออเดอร์ที่ผูกกับลูกค้ารายนี้</p>'}</div>`;
        document.getElementById('modal-overlay').classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    // --- Sales History View ---
    renderSalesView: (container) => {
        // 1. Get Filtered Data
        const { sales, periodLabel } = App.getFilteredSales();
        const totalRevenue = sales.reduce((sum, s) => sum + s.total, 0);
        const billCount = sales.length;

        // Calculate Max Profit Bill
        let maxProfitBill = 0;
        let maxProfitBillId = null;
        const allProducts = DB.getProducts(); // For cost fallback

        sales.forEach(sale => {
            let billProfit = 0;
            sale.items.forEach(item => {
                // Try to get cost from item (snapshot) -> fallback to current product cost -> 0
                let cost = item.cost;
                if (cost === undefined || cost === null) {
                    const product = allProducts.find(p => p.id === item.id);
                    cost = product ? (product.cost || 0) : 0;
                }
                billProfit += App.getLineTotal(item) - (cost * item.qty);
            });
            if (billProfit > maxProfitBill) {
                maxProfitBill = billProfit;
                maxProfitBillId = sale.billId;
            }
        });

        // 2. Render UI
        container.innerHTML = `
            <h2>ยอดขาย <small style="font-size:14px; color:#666; font-weight:normal;">(${periodLabel})</small></h2>
            
            <!-- Filters -->
            <div class="filter-bar">
                <button class="filter-btn ${App.state.salesFilter === 'today' ? 'active' : ''}" onclick="App.setSalesFilter('today')">วันนี้</button>
                <button class="filter-btn ${App.state.salesFilter === '7days' ? 'active' : ''}" onclick="App.setSalesFilter('7days')">7 วันล่าสุด</button>
                <button class="filter-btn ${App.state.salesFilter === '30days' ? 'active' : ''}" onclick="App.setSalesFilter('30days')">30 วันล่าสุด</button>
                <button class="filter-btn ${App.state.salesFilter === 'all' ? 'active' : ''}" onclick="App.setSalesFilter('all')">ทั้งหมด</button>
            </div>

            <!-- Dashboard -->
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:15px; margin-bottom:20px;">
                <div style="background:var(--primary-color); color:white; padding:20px; border-radius:12px; box-shadow:var(--shadow-md);">
                    <div style="font-size:14px; opacity:0.9;">ยอดขายรวม</div>
                    <div style="font-size:28px; font-weight:bold;">${Utils.formatCurrency(totalRevenue)}</div>
                </div>
                <div style="background:white; padding:20px; border-radius:12px; box-shadow:var(--shadow-sm);">
                    <div style="font-size:14px; color:#666;">จำนวนบิล</div>
                    <div style="font-size:28px; font-weight:bold; color:var(--neutral-900);">${billCount}</div>
                </div>
                <div onclick="${maxProfitBillId ? `App.showBillDetailByID('${maxProfitBillId}')` : ''}" style="background:white; padding:20px; border-radius:12px; box-shadow:var(--shadow-sm); cursor:${maxProfitBillId ? 'pointer' : 'default'};">
                    <div style="font-size:14px; color:#666;">กำไรสูงสุด/บิล</div>
                    <div style="font-size:28px; font-weight:bold; color:var(--success-color);">${Utils.formatCurrency(maxProfitBill)}</div>
                </div>
            </div>

            <!-- Tabs -->
            <div class="segmented-control" style="overflow-x:auto; padding-bottom:5px;">
                <div class="segment-btn ${App.state.salesTab === 'bills' ? 'active' : ''}" onclick="App.setSalesTab('bills')">บิล</div>
                <div class="segment-btn ${App.state.salesTab === 'top' ? 'active' : ''}" onclick="App.setSalesTab('top')">ขายดี (จำนวน)</div>
                <div class="segment-btn ${App.state.salesTab === 'top_profit' ? 'active' : ''}" onclick="App.setSalesTab('top_profit')">กำไร (สินค้า)</div>
                <div class="segment-btn ${App.state.salesTab === 'profit_categories' ? 'active' : ''}" onclick="App.setSalesTab('profit_categories')">กำไร (หมวด)</div>
                <div class="segment-btn ${App.state.salesTab === 'report' ? 'active' : ''}" onclick="App.setSalesTab('report')">รายงาน</div>
            </div>

            <!-- Content Area -->
            <div id="sales-content-area" style="background:white; border-radius:12px; overflow:hidden; box-shadow:var(--shadow-sm); min-height:300px;">
                ${App.renderSalesContent(sales)}
            </div>
        `;
    },

    setSalesFilter: (filter) => {
        App.state.salesFilter = filter;
        App.renderView('sales');
    },

    setSalesTab: (tab) => {
        App.state.salesTab = tab;
        App.renderView('sales');
    },

    getFilteredSales: () => {
        const allSales = DB.getSales().sort((a, b) => new Date(b.date) - new Date(a.date));
        const now = new Date();
        const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

        let filtered = [];
        let label = '';

        switch (App.state.salesFilter) {
            case 'today':
                filtered = allSales.filter(s => new Date(s.date).getTime() >= todayStart);
                label = 'Today';
                break;
            case '7days':
                const sevenDaysAgo = todayStart - (6 * 24 * 60 * 60 * 1000);
                filtered = allSales.filter(s => new Date(s.date).getTime() >= sevenDaysAgo);
                label = 'Last 7 Days';
                break;
            case '30days':
                const thirtyDaysAgo = todayStart - (29 * 24 * 60 * 60 * 1000);
                filtered = allSales.filter(s => new Date(s.date).getTime() >= thirtyDaysAgo);
                label = 'Last 30 Days';
                break;
            case 'all':
                filtered = allSales;
                label = 'All Time';
                break;
            default: // fallback to today
                filtered = allSales.filter(s => new Date(s.date).getTime() >= todayStart);
                label = 'Today';
        }

        return { sales: filtered, periodLabel: label };
    },

    renderSalesContent: (sales) => {
        // Special Case: Report Tab doesn't use the main 'sales' filter in the same way, 
        // it uses its own Date Range. BUT to keep it consistent, if user selects 'report',
        // we show the report UI.
        if (App.state.salesTab === 'report') return App.renderSalesReport();

        if (sales.length === 0) return '<div style="padding:40px; text-align:center; color:#999;">ไม่มีข้อมูลในช่วงเวลานี้</div>';

        switch (App.state.salesTab) {
            case 'bills': return App.renderBillList(sales);
            case 'top': return App.renderBestSellers(sales);
            case 'top_profit': return App.renderTopProfit(sales);
            case 'profit_categories': return App.renderProfitByCategory(sales);
            case 'categories': return App.renderCategoryBreakdown(sales);
            default: return App.renderBillList(sales);
        }
    },

    renderSalesReport: () => {
        // 1. Date Controls
        const controlHtml = `
            <div style="position:sticky; top:0; z-index:10; padding:15px; border-bottom:1px solid #eee; background:var(--neutral-100); box-shadow:0 2px 5px rgba(0,0,0,0.05);">
                <div style="font-weight:bold; margin-bottom:10px; color:var(--primary-color);">รายงานสรุปยอดขาย (รายวัน)</div>
                <div style="display:flex; flex-wrap:wrap; gap:10px; align-items:flex-end;">
                    <div>
                        <label style="font-size:12px; display:block;">จากวันที่</label>
                        <input type="date" id="report-start" value="${App.state.salesReport.startDate}" 
                            onchange="App.state.salesReport.startDate = this.value"
                            style="padding:8px; border:1px solid #ddd; border-radius:4px;">
                    </div>
                    <div>
                        <label style="font-size:12px; display:block;">ถึงวันที่</label>
                        <input type="date" id="report-end" value="${App.state.salesReport.endDate}" 
                            onchange="App.state.salesReport.endDate = this.value"
                            style="padding:8px; border:1px solid #ddd; border-radius:4px;">
                    </div>
                    <button class="primary-btn" onclick="App.renderView('sales')" style="padding:8px 20px;">
                        ค้นหา
                    </button>
                    <button class="secondary-btn" onclick="App.exportSalesReport()" style="padding:8px 20px; display:flex; align-items:center; gap:5px;">
                        <span class="material-symbols-rounded">download</span> CSV
                    </button>
                </div>
            </div>
        `;

        // 2. Filter Data by Range
        const start = new Date(App.state.salesReport.startDate);
        start.setHours(0, 0, 0, 0);
        const end = new Date(App.state.salesReport.endDate);
        end.setHours(23, 59, 59, 999);

        const allSales = DB.getSales().sort((a, b) => new Date(a.date) - new Date(b.date)); // Sort ASC by Date
        const rangeSales = allSales.filter(s => {
            const d = new Date(s.date);
            return d >= start && d <= end;
        });

        if (rangeSales.length === 0) {
            return controlHtml + '<div style="padding:40px; text-align:center; color:#999;">ไม่พบข้อมูลในช่วงวันที่เลือก</div>';
        }

        // 3. Aggregate Data (Date -> Product)
        const allProducts = DB.getProducts();
        const reportRows = [];
        // Structure: { dateStr, productId, productName, qty, total, profit }

        rangeSales.forEach(sale => {
            const dateStr = new Date(sale.date).toLocaleDateString('th-TH');

            sale.items.forEach(item => {
                // Find existing row
                let row = reportRows.find(r => r.dateStr === dateStr && r.productId === item.id);

                // Profit Calc
                let cost = item.cost;
                if (cost === undefined || cost === null) {
                    const product = allProducts.find(p => p.id === item.id);
                    cost = product ? (product.cost || 0) : 0;
                }
                const profit = App.getLineTotal(item) - (cost * item.qty);

                if (!row) {
                    row = {
                        dateStr,
                        productId: item.id,
                        productName: item.name,
                        qty: 0,
                        total: 0,
                        profit: 0
                    };
                    reportRows.push(row);
                }

                row.qty += item.qty;
                row.total += App.getLineTotal(item);
                row.profit += profit;
            });
        });

        // 4. Summaries
        const grandTotal = reportRows.reduce((sum, r) => sum + r.total, 0);
        const grandProfit = reportRows.reduce((sum, r) => sum + r.profit, 0);

        // 5. Render Table
        const tableHtml = `
            <div style="overflow-x:auto;">
                <table style="width:100%; border-collapse:collapse; min-width:600px;">
                    <thead style="background:var(--neutral-100); color:#666; font-size:13px;">
                        <tr>
                            <th style="padding:10px; text-align:left;">วันที่</th>
                            <th style="padding:10px; text-align:left;">สินค้า</th>
                            <th style="padding:10px; text-align:center;">จำนวน</th>
                            <th style="padding:10px; text-align:right;">ยอดขาย</th>
                            <th style="padding:10px; text-align:right;">กำไร</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${reportRows.map(row => `
                            <tr style="border-bottom:1px solid #eee; font-size:13px;">
                                <td style="padding:10px;">${row.dateStr}</td>
                                <td style="padding:10px;">${row.productName}</td>
                                <td style="padding:10px; text-align:center;">${row.qty}</td>
                                <td style="padding:10px; text-align:right;">${Utils.formatCurrency(row.total)}</td>
                                <td style="padding:10px; text-align:right; color:var(--success-color);">+${Utils.formatCurrency(row.profit)}</td>
                            </tr>
                        `).join('')}
                    </tbody>
                    <tfoot style="background:#f9f9f9; font-weight:bold;">
                        <tr>
                            <td colspan="3" style="padding:15px; text-align:right;">รวม (Total)</td>
                            <td style="padding:15px; text-align:right;">${Utils.formatCurrency(grandTotal)}</td>
                            <td style="padding:15px; text-align:right; color:var(--success-color);">+${Utils.formatCurrency(grandProfit)}</td>
                        </tr>
                    </tfoot>
                </table>
            </div>
        `;

        return controlHtml + tableHtml;
    },

    exportSalesReport: () => {
        // Re-calculate data (or store it in global temp, but re-calc is safer for now)
        const start = new Date(App.state.salesReport.startDate);
        start.setHours(0, 0, 0, 0);
        const end = new Date(App.state.salesReport.endDate);
        end.setHours(23, 59, 59, 999);

        const allSales = DB.getSales().sort((a, b) => new Date(a.date) - new Date(b.date));
        const rangeSales = allSales.filter(s => {
            const d = new Date(s.date);
            return d >= start && d <= end;
        });

        if (rangeSales.length === 0) {
            App.alert('ไม่พบข้อมูลที่จะ Export');
            return;
        }

        const allProducts = DB.getProducts();
        const reportRows = [];

        rangeSales.forEach(sale => {
            const dateStr = new Date(sale.date).toLocaleDateString('th-TH');
            sale.items.forEach(item => {
                let row = reportRows.find(r => r.dateStr === dateStr && r.productId === item.id);
                let cost = item.cost;
                if (cost === undefined || cost === null) {
                    const product = allProducts.find(p => p.id === item.id);
                    cost = product ? (product.cost || 0) : 0;
                }
                const profit = App.getLineTotal(item) - (cost * item.qty);

                if (!row) {
                    row = {
                        dateStr,
                        productId: item.id,
                        productName: item.name,
                        qty: 0,
                        total: 0,
                        profit: 0
                    };
                    reportRows.push(row);
                }
                row.qty += item.qty;
                row.total += App.getLineTotal(item);
                row.profit += profit;
            });
        });

        // Generate CSV
        let csvContent = "data:text/csv;charset=utf-8,\uFEFF"; // Add BOM for Thai support
        csvContent += "วันที่,สินค้า,จำนวน,ยอดขาย,กำไร\n";

        reportRows.forEach(row => {
            // Escape commas in product name
            const safeName = `"${row.productName.replace(/"/g, '""')}"`;
            csvContent += `${row.dateStr},${safeName},${row.qty},${row.total.toFixed(2)},${row.profit.toFixed(2)}\n`;
        });

        // Summary Row
        const grandTotal = reportRows.reduce((sum, r) => sum + r.total, 0);
        const grandProfit = reportRows.reduce((sum, r) => sum + r.profit, 0);
        csvContent += `,,รวม (Total),${grandTotal.toFixed(2)},${grandProfit.toFixed(2)}\n`;

        const encodedUri = encodeURI(csvContent);
        const link = document.createElement("a");
        link.setAttribute("href", encodedUri);
        link.setAttribute("download", `sales_report_${App.state.salesReport.startDate}_${App.state.salesReport.endDate}.csv`);
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
    },

    renderBillList: (sales) => {
        return `
            <table style="width:100%; border-collapse:collapse;">
                <thead style="background:var(--neutral-100);">
                    <tr style="text-align:left; color:#666; font-size:14px;">
                        <th style="padding:15px;">เวลา</th>
                        <th style="padding:15px;">สินค้า</th>
                        <th style="padding:15px; text-align:right;">ยอดเงิน</th>
                        <th style="padding:15px; width:50px;"></th>
                    </tr>
                </thead>
                <tbody>
                    ${sales.map((sale, index) => {
            return `
                        <tr style="border-bottom:1px solid #eee; cursor:pointer;" onclick="App.showBillDetailByID('${sale.billId}')">
                            <td style="padding:15px; font-size:14px; color:#666;">
                                ${new Date(sale.date).toLocaleString('th-TH', { hour: '2-digit', minute: '2-digit', day: 'numeric', month: 'short' })}
                            </td>
                            <td style="padding:15px;">
                                ${sale.items.length} รายการ ${sale.note ? `<span style="font-size:11px; font-weight:bold; padding:2px 6px; border-radius:4px; background:#e0f7fa; color:#006064; margin-left:5px;">${sale.note}</span>` : ''}
                                <div style="font-size:12px; color:#999;">${sale.items[0].name} ${sale.items.length > 1 ? `และอีก ${sale.items.length - 1} รายการ` : ''}</div>
                            </td>
                            <td style="padding:15px; text-align:right; font-weight:bold; color:var(--primary-color);">
                                ${Utils.formatCurrency(sale.total)}
                            </td>
                            <td style="padding:15px; text-align:center; color:#ccc;">
                                <span class="material-symbols-rounded">chevron_right</span>
                            </td>
                        </tr>
                    `}).join('')}
                </tbody>
            </table>
        `;
    },

    renderBestSellers: (sales) => {
        // Aggregate
        const productStats = {};
        sales.forEach(sale => {
            sale.items.forEach(item => {
                if (!productStats[item.id]) {
                    productStats[item.id] = {
                        name: item.name,
                        qty: 0,
                        total: 0,
                        id: item.id
                    };
                }
                productStats[item.id].qty += item.qty;
                productStats[item.id].total += App.getLineTotal(item);
            });
        });

        const sorted = Object.values(productStats).sort((a, b) => b.qty - a.qty);
        const maxQty = sorted.length > 0 ? sorted[0].qty : 1;

        return `
            <div style="padding:20px;">
                <h3 style="margin-bottom:15px; font-size:16px;">สินค้าขายดี (ตามจำนวนชิ้น)</h3>
                ${sorted.map((p, i) => `
                    <div class="chart-row">
                        <div class="rank-badge ${i < 3 ? 'top-' + (i + 1) : ''}">${i + 1}</div>
                        <div style="flex:1;">
                            <div style="display:flex; justify-content:space-between; margin-bottom:5px;">
                                <span style="font-weight:bold; font-size:14px;">${p.name}</span>
                                <span style="font-size:14px; color:#666;">${p.qty} ชิ้น</span>
                            </div>
                            <div style="width:100%; background:#f0f0f0; height:8px; border-radius:4px; overflow:hidden;">
                                <div style="width:${(p.qty / maxQty) * 100}%; background:var(--primary-color); height:100%;"></div>
                            </div>
                            <div style="text-align:right; font-size:12px; color:#999; margin-top:2px;">${Utils.formatCurrency(p.total)}</div>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    },

    renderTopProfit: (sales) => {
        // Aggregate Profit
        const productStats = {};
        const allProducts = DB.getProducts();

        sales.forEach(sale => {
            sale.items.forEach(item => {
                if (!productStats[item.id]) {
                    productStats[item.id] = {
                        name: item.name,
                        profit: 0
                    };
                }
                // Profit Calculation
                let cost = item.cost;
                if (cost === undefined || cost === null) {
                    const product = allProducts.find(p => p.id === item.id);
                    cost = product ? (product.cost || 0) : 0;
                }
                const profit = App.getLineTotal(item) - (cost * item.qty);
                productStats[item.id].profit += profit;
            });
        });

        const sorted = Object.values(productStats).sort((a, b) => b.profit - a.profit);
        const maxProfit = sorted.length > 0 ? sorted[0].profit : 1;

        return `
            <div style="padding:20px;">
                <h3 style="margin-bottom:15px; font-size:16px;">สินค้าทำกำไรสูงสุด</h3>
                ${sorted.map((p, i) => `
                    <div class="chart-row">
                        <div class="rank-badge ${i < 3 ? 'top-' + (i + 1) : ''}">${i + 1}</div>
                        <div style="flex:1;">
                            <div style="display:flex; justify-content:space-between; margin-bottom:5px;">
                                <span style="font-weight:bold; font-size:14px;">${p.name}</span>
                                <span style="font-size:14px; color:var(--success-color);">+${Utils.formatCurrency(p.profit)}</span>
                            </div>
                            <div style="width:100%; background:#f0f0f0; height:8px; border-radius:4px; overflow:hidden;">
                                <div style="width:${Math.max(0, (p.profit / maxProfit) * 100)}%; background:var(--success-color); height:100%;"></div>
                            </div>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    },

    renderProfitByCategory: (sales) => {
        const groupStats = {};
        const allProducts = DB.getProducts();

        sales.forEach(sale => {
            sale.items.forEach(item => {
                // Try to find group
                let group = 'Uncategorized';
                if (item.group) group = item.group;
                else {
                    const fresh = allProducts.find(p => p.id === item.id);
                    if (fresh && fresh.group) group = fresh.group;
                }

                // Profit
                let cost = item.cost;
                if (cost === undefined || cost === null) {
                    const product = allProducts.find(p => p.id === item.id);
                    cost = product ? (product.cost || 0) : 0;
                }
                const profit = App.getLineTotal(item) - (cost * item.qty);

                if (!groupStats[group]) groupStats[group] = 0;
                groupStats[group] += profit;
            });
        });

        const sorted = Object.entries(groupStats)
            .map(([name, total]) => ({ name, total }))
            .sort((a, b) => b.total - a.total);

        const totalProfit = sorted.reduce((sum, g) => sum + g.total, 0);

        return `
            <div style="padding:20px;">
                <h3 style="margin-bottom:15px; font-size:16px;">กำไรตามหมวดหมู่</h3>
                ${sorted.map(g => `
                    <div class="chart-row">
                        <div class="chart-label">${g.name}</div>
                        <div class="chart-bar-container">
                            <div class="chart-bar-fill" style="width:${Math.max(0, (g.total / totalProfit) * 100)}%; background:var(--success-color);"></div>
                        </div>
                        <div class="chart-value" style="color:var(--success-color);">+${Utils.formatCurrency(g.total)}</div>
                    </div>
                `).join('')}
            </div>
        `;
    },

    renderCategoryBreakdown: (sales) => {
        const groupStats = {};
        const allProducts = DB.getProducts(); // Need to lookup group if not in item

        sales.forEach(sale => {
            sale.items.forEach(item => {
                // Try to find group
                let group = 'Uncategorized';
                if (item.group) group = item.group;
                else {
                    const fresh = allProducts.find(p => p.id === item.id);
                    if (fresh && fresh.group) group = fresh.group;
                }

                if (!groupStats[group]) groupStats[group] = 0;
                groupStats[group] += App.getLineTotal(item);
            });
        });

        const sorted = Object.entries(groupStats)
            .map(([name, total]) => ({ name, total }))
            .sort((a, b) => b.total - a.total);

        const totalSales = sorted.reduce((sum, g) => sum + g.total, 0);

        return `
            <div style="padding:20px;">
                <h3 style="margin-bottom:15px; font-size:16px;">ยอดขายตามหมวดหมู่</h3>
                ${sorted.map(g => `
                    <div class="chart-row">
                        <div class="chart-label">${g.name}</div>
                        <div class="chart-bar-container">
                            <div class="chart-bar-fill" style="width:${(g.total / totalSales) * 100}%;"></div>
                        </div>
                        <div class="chart-value">${Utils.formatCurrency(g.total)}</div>
                    </div>
                `).join('')}
            </div>
        `;
    },

    showBillDetailByID: (billId) => {
        const allSales = DB.getSales().sort((a, b) => new Date(b.date) - new Date(a.date));
        const index = allSales.findIndex(s => s.billId === billId);
        if (index >= 0) App.showBillDetail(index);
    },

    showBillDetail: (index) => {
        App.closeModals(); // One-by-one rule
        const sale = DB.getSales().sort((a, b) => new Date(b.date) - new Date(a.date))[index];
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('price-check-modal'); // Re-use generic modal

        modal.innerHTML = `
            <h2>รายละเอียดบิล</h2>
            ${sale.note ? `<div style="font-size:13px; color:#006064; background:#e0f7fa; padding:6px 12px; border-radius:8px; margin-bottom:12px; font-weight:bold; display:inline-block;">📝 หมายเหตุ: ${sale.note}</div>` : ''}
            <div style="display:flex; justify-content:space-between; color:#666; font-size:14px; margin-bottom:15px;">
                <span>${new Date(sale.date).toLocaleString('th-TH')}</span>
                <span style="font-weight:bold;">${sale.billId}</span>
            </div>
            
            <div style="max-height:300px; overflow-y:auto; border-top:1px solid #eee; border-bottom:1px solid #eee; padding:10px 0;">
                <table style="width:100%;">
                    ${sale.items.map(item => `
                        <tr>
                            <td style="padding:5px 0;">${Utils.escapeHTML(item.name)} <span style="font-size:12px; color:#999;">x${item.qty}</span></td>
                            <td style="text-align:right;">${Utils.formatCurrency(App.getLineTotal(item))}</td>
                        </tr>
                    `).join('')}
                </table>
            </div>
            
            <div style="display:flex; justify-content:space-between; margin-top:15px; font-weight:bold; font-size:18px;">
                <span>รวมทั้งสิ้น</span>
                <span>${Utils.formatCurrency(sale.total)}</span>
            </div>

            <div style="display:flex; gap:10px; margin-top:20px;">
                <button class="secondary-btn" style="flex:1; background:#fff3e0; color:#e65100; border:1px solid #ffcc80;" onclick="App.editHistoricalBill('${sale.billId}')">
                    <span class="material-symbols-rounded" style="vertical-align:bottom;">edit_note</span> แก้ไขบิล
                </button>
                <button class="primary-btn" style="flex:1;" onclick="App.printReceiptFromHistory(${index})">
                    <span class="material-symbols-rounded" style="vertical-align:bottom; margin-right:5px;">print</span> พิมพ์
                </button>
            </div>
            <button class="secondary-btn" style="width:100%; margin-top:10px;" onclick="App.closeModals()">ปิด</button>
        `;

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    editHistoricalBill: async (billId) => {
        if (App.state.cart.length > 0) {
            await App.alert('⚠️ ดำเนินการไม่ได้:\nคุณมีสินค้าค้างอยู่ในตะกร้า\nกรุณา "พักบิล" หรือลบตะกร้าทิ้งก่อนทำการแก้ไขบิลเก่าครับ');
            return;
        }

        App.closeModals(); // REQUEST: Hide detail modal before confirmation
        if (!await App.confirm('⚠️ คำเตือน: การแก้ไขบิลจะทำการ:\n1. คืนสต็อกสินค้าเดิมกลับเข้าระบบ\n2. นำรายการสินค้าเข้าตะกร้าเพื่อให้แก้ไข\n\nคุณต้องการดำเนินการต่อหรือไม่?')) return;

        const sale = DB.getSaleById(billId);
        if (!sale) {
            await App.alert('ไม่พบข้อมูลบิลนี้');
            return;
        }

        // 1. Revert Stock (Add back)
        sale.items.forEach(item => {
            if (item.parentId && item.packSize) {
                DB.updateStock(item.parentId, -(item.qty * item.packSize)); // Negative to ADD
            } else {
                DB.updateStock(item.id, -(item.qty));
            }
        });

        // 2. Load to Cart (Deep copy and track originalQty)
        App.state.cart = JSON.parse(JSON.stringify(sale.items)).map(item => ({ ...item, originalQty: item.qty }));
        App.state.editingBillId = sale.billId;
        App.state.editingSaleDate = sale.date;

        // 3. Switch View
        App.renderCart();
        App.closeModals();
        App.renderView('pos');

        await App.alert(`โหลดบิล ${billId} เรียบร้อย\nแก้ไขรายการแล้วกด "ชำระเงิน" เพื่อบันทึกทับบิลเดิม`);
    },

    VERSION: '1.0.9 (29/12/2026)', // Payment success celebration overlay with change highlight & chime

    renderUserSession: (user, syncState = 'synced') => {
        const bar = document.getElementById('user-session-bar');
        if (!bar) return;
        if (!user) {
            bar.classList.add('hidden');
            return;
        }
        const email = document.getElementById('user-session-email');
        const role = document.getElementById('user-session-role');
        const cloud = document.getElementById('user-session-cloud');
        if (email) email.textContent = user.email || 'บัญชี Firebase';
        if (role) role.textContent = `${DB.userRole === 'admin' ? 'ผู้ดูแลระบบ' : 'พนักงาน'} · ${syncState === 'syncing' ? 'กำลังซิงค์ข้อมูล' : 'Firebase เชื่อมต่อแล้ว'}`;
        if (cloud) cloud.textContent = syncState === 'syncing' ? 'cloud_sync' : 'cloud_done';
        bar.classList.toggle('syncing', syncState === 'syncing');
        bar.classList.remove('hidden');
        App.updateVoicePriceButton();
    },

    openAccountModal: () => {
        const user = DB.currentUser;
        if (!user) return;
        const mediaPrefs = DB.getSettings();
        App.closeModals();
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('account-modal');
        modal.innerHTML = `
            <div class="account-sheet-header">
                <span class="material-symbols-rounded">account_circle</span>
                <div><h2>บัญชีที่กำลังใช้งาน</h2><p>${Utils.escapeHTML(user.email || '')}</p></div>
                <button type="button" onclick="App.closeModals()" aria-label="ปิด"><span class="material-symbols-rounded">close</span></button>
            </div>
            <div class="account-sheet-status"><span class="material-symbols-rounded">cloud_done</span><div><strong>Firebase เชื่อมต่อแล้ว</strong><small>สิทธิ์: ${DB.userRole === 'admin' ? 'ผู้ดูแลระบบ' : 'พนักงาน'}</small></div></div>
            <div class="account-permissions">
                <h3>สิทธิ์และการแจ้งเตือนในแอป</h3>
                <label><span class="material-symbols-rounded">volume_up</span><span><strong>เสียงพูดอ่านราคา</strong><small>พูดบอกราคาอัตโนมัติเมื่อสแกนสินค้า</small></span><input type="checkbox" ${mediaPrefs.voicePriceSpeechEnabled !== false ? 'checked' : ''} onchange="App.setMediaAccess('voicePrice', this.checked)"></label>
                <label><span class="material-symbols-rounded">mic</span><span><strong>ค้นหาด้วยเสียง</strong><small>จำการตั้งค่านี้ไว้ในเครื่อง</small></span><input type="checkbox" ${mediaPrefs.microphoneEnabled !== false ? 'checked' : ''} onchange="App.setMediaAccess('microphone', this.checked)"></label>
                <label><span class="material-symbols-rounded">photo_camera</span><span><strong>กล้องสแกนบาร์โค้ด</strong><small>จำการตั้งค่านี้ไว้ในเครื่อง</small></span><input type="checkbox" ${mediaPrefs.cameraEnabled !== false ? 'checked' : ''} onchange="App.setMediaAccess('camera', this.checked)"></label>
                <p>สวิตช์นี้หยุดแอปไม่ให้ใช้ไมค์หรือกล้อง หากต้องการถอนสิทธิ์ของ Safari ให้เปลี่ยนที่ “การตั้งค่าเว็บไซต์” ของ iPhone</p>
            </div>
            <button class="account-sheet-action" type="button" onclick="App.sendCurrentUserPasswordReset()"><span class="material-symbols-rounded">lock_reset</span><span><strong>ตั้งรหัสผ่านใหม่</strong><small>ส่งลิงก์ไปยังอีเมลบัญชีนี้</small></span></button>
            <button class="account-sheet-action danger" type="button" onclick="App.logoutCurrentUser()"><span class="material-symbols-rounded">logout</span><span><strong>ออกจากระบบ</strong><small>ข้อมูลสต็อกใน Firebase จะไม่ถูกลบ</small></span></button>`;
        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    setMediaAccess: async (feature, enabled) => {
        if (feature === 'microphone') {
            await DB.saveSettings({ microphoneEnabled: enabled });
            if (!enabled && App.state.voiceListening) {
                App.state.voiceListening = false;
                try { App.voiceRecognition?.abort(); } catch (_) {}
                App.updateVoiceSearchButton();
            }
        } else if (feature === 'camera') {
            await DB.saveSettings({ cameraEnabled: enabled });
            if (!enabled && App.state.cameraScanner.active) App.closeCameraScanner();
        } else if (feature === 'voicePrice') {
            await DB.saveSettings({ voicePriceSpeechEnabled: enabled });
            App.updateVoicePriceButton();
            if (enabled) App.speakPrice(10, true);
        }
    },

    sendCurrentUserPasswordReset: async () => {
        const email = DB.currentUser?.email;
        if (!email) return;
        const result = await DB.sendPasswordReset(email);
        if (result.success) await App.alert(`ส่งลิงก์ตั้งรหัสผ่านใหม่ไปที่\n${email}\n\nกรุณาตรวจกล่องจดหมายและจดหมายขยะ`);
        else await App.alert(result.message);
    },

    logoutCurrentUser: async () => {
        if (!await App.confirm('ต้องการออกจากระบบบัญชีนี้ใช่หรือไม่?', 'ออกจากระบบ')) return;
        App.closeModals();
        await DB.logout();
    },

    checkForAppUpdate: async () => {
        try {
            const response = await fetch(`version.json?t=${Date.now()}`, { cache: 'no-store' });
            if (!response.ok) return;
            const remote = await response.json();
            const current = App.VERSION.split(' ')[0];
            if (remote.version && remote.version !== current) {
                const url = new URL(window.location.href);
                if (url.searchParams.get('v') === remote.version) return;
                url.searchParams.set('v', remote.version);
                window.location.replace(url.toString());
            }
        } catch (_) {}
    },

    requestPasswordReset: async () => {
        const emailInput = document.getElementById('login-email');
        const status = document.getElementById('password-reset-status');
        const button = document.getElementById('btn-forgot-password');
        if (!emailInput || !status || !button) return;
        const email = emailInput.value.trim();
        status.className = 'login-reset-status';
        status.textContent = '';
        if (!email) {
            status.classList.add('error');
            status.textContent = 'กรุณากรอกอีเมล แล้วกดลืมรหัสผ่านอีกครั้ง';
            emailInput.focus();
            return;
        }
        button.disabled = true;
        button.textContent = 'กำลังส่งอีเมล…';
        const result = await DB.sendPasswordReset(email);
        button.disabled = false;
        button.textContent = 'ลืมรหัสผ่าน?';
        if (result.success) {
            status.classList.add('success');
            status.textContent = `ส่งลิงก์ตั้งรหัสผ่านใหม่ไปที่ ${email} แล้ว กรุณาตรวจกล่องจดหมายและจดหมายขยะ`;
        } else {
            status.classList.add('error');
            status.textContent = result.message;
        }
    },

    formatStockBreakdown: (product, stockValue = null) => {
        const stock = Math.max(0, Number(stockValue === null ? product.stock : stockValue) || 0);
        const unitsPerBox = Math.max(0, parseInt(product.unitsPerBox) || 0);
        const unitLabel = product.unitLabel || 'ชิ้น';
        if (unitsPerBox <= 1) return `${stock} ${unitLabel}`;
        const boxes = Math.floor(stock / unitsPerBox);
        const looseUnits = stock % unitsPerBox;
        return `${boxes} กล่อง ${looseUnits} ${unitLabel} (รวม ${stock} ${unitLabel})`;
    },

    // --- Settings View ---
    renderSettingsView: (container) => {
        const settings = DB.getSettings();
        let approvalsBtn = '';
        if (DB.userRole === 'admin') {
            approvalsBtn = `
            <div style="margin-bottom:20px;">
                <button onclick="App.renderView('approvals')" style="width:100%; padding:15px; background:var(--warning-color); color:white; border:none; border-radius:8px; font-size:18px; font-weight:bold; cursor:pointer; display:flex; justify-content:center; align-items:center; gap:10px;">
                    <span class="material-symbols-rounded">pending_actions</span>
                    รายการรออนุมัติจากพนักงาน
                </button>
            </div>`;
        }

        container.innerHTML = `
            <div class="settings-page-header">
                <h2>ตั้งค่าระบบ</h2>
                <div style="font-size:14px; color:#888; margin-bottom:5px;">เวอร์ชัน ${App.VERSION}</div>
            </div>
            ${approvalsBtn}
            <div class="settings-grid">
                <!-- Store Config -->
                <div class="settings-card">
                    <h3>ข้อมูลร้านค้า</h3>
                    <p style="color:#666; font-size:14px; margin-bottom:15px;">ชื่อนี้จะปรากฏบนใบเสร็จ (ไม่มีผลกับบิลเก่า)</p>
                    <label>ชื่อร้าน</label>
                    <input type="text" id="set-store-name" value="${settings.storeName}" style="width:100%; padding:10px; font-size:18px; margin-bottom:10px;">
                    
                    <label>ที่อยู่ร้าน (บรรทัดที่ 1)</label>
                    <input type="text" id="set-address" value="${settings.address || ''}" placeholder="บ้านเลขที่, ถนน, แขวง/ตำบล" style="width:100%; padding:10px; font-size:16px; margin-bottom:10px;">
                    
                    <label>เบอร์โทรศัพท์</label>
                    <input type="tel" id="set-phone" value="${settings.phone || ''}" placeholder="08x-xxx-xxxx" style="width:100%; padding:10px; font-size:16px; margin-bottom:10px;">

                    <button class="primary-btn" onclick="App.saveStoreName()">บันทึกข้อมูลร้าน</button>
                </div>
                <!-- Security Config -->
                <div class="settings-card">
                    <h3>ความปลอดภัย</h3>
                    <div style="margin-bottom:15px;">
                        <label>เปลี่ยนรหัสผ่าน (PIN)</label>
                        <input type="password" id="set-new-pin" placeholder="รหัสใหม่ 4 หลัก" maxlength="4" style="width:100%; padding:10px; font-size:18px; letter-spacing:2px; margin-top:5px;">
                    </div>
                    <button class="secondary-btn" onclick="App.changePin()">เปลี่ยนรหัสผ่าน</button>
                </div>
                <!-- Backup -->
                <div class="settings-card settings-card-centered">
                    <span class="material-symbols-rounded" style="font-size:48px; color:var(--primary-color);">cloud_download</span>
                    <h3>สำรองข้อมูล</h3>
                    <button class="primary-btn" onclick="App.backupData()">Download Backup</button>
                </div>
                <!-- Firebase Sync -->
                <div class="settings-card settings-card-centered">
                    <span class="material-symbols-rounded" style="font-size:48px; color:#f57c00;">cloud_sync</span>
                    <h3>ซิงก์จำนวนสต็อก</h3>
                    <p style="color:#666; font-size:14px; margin-bottom:15px;">ส่งเฉพาะจำนวนคงเหลือ ไม่ส่งชื่อ ราคา หรือรูปสินค้า</p>
                    <button class="primary-btn" style="background:#f57c00; border:none;" onclick="App.uploadProductsToFirebase(event)">ส่งสต็อกไป Firebase</button>
                </div>
                <!-- Restore -->
                <div class="settings-card settings-card-centered">
                    <span class="material-symbols-rounded" style="font-size:48px; color:var(--warning-color);">cloud_upload</span>
                    <h3>เรียกคืนข้อมูล</h3>
                    <input type="file" id="restore-input" accept=".json" style="display:none;" onchange="App.restoreData(this)">
                    <button class="secondary-btn" onclick="document.getElementById('restore-input').click()">Upload Backup</button>
                </div>

                <!-- Storage Management (Expand Storage) -->
                <div id="storage-management-card" style="background:var(--primary-light); padding:20px; border-radius:12px; box-shadow:var(--shadow-sm); text-align:center; grid-column:1 / -1; border:2px dashed var(--primary-color); margin-top:10px;">
                    <div style="display:flex; flex-direction:column; align-items:center; gap:10px;">
                        <span class="material-symbols-rounded" style="font-size:48px; color:var(--primary-color);">speed</span>
                        <h3 style="margin:0; color:var(--primary-color);">จัดการพื้นที่จัดเก็บและการแสดงผล</h3>
                        <p style="color:var(--primary-dark); font-size:14px; margin-bottom:5px; max-width:500px;">
                            หากพบปัญหา <b>"พื้นที่เต็ม"</b> หรือเครื่องเริ่มทำงานช้าลง ให้กดปุ่มนี้เพื่อบีบอัดรูปภาพเก่าทั้งหมดในระบบ (ช่วยให้เก็บสินค้าได้เพิ่มขึ้นอีกหลายเท่าตัว)
                        </p>
                        <button class="primary-btn" onclick="App.runStorageCleanup()" style="min-width:250px; height:50px; font-size:16px;">
                            <span class="material-symbols-rounded" style="vertical-align:middle; margin-right:8px;">auto_fix_high</span>
                            ขยายพื้นที่จัดเก็บ (บีบอัดรูปภาพเก่า)
                        </button>
                        <div id="cleanup-progress" style="margin-top:10px; font-size:14px; color:var(--primary-color); font-weight:bold; display:none;">
                             กำลังขยายพื้นที่...
                        </div>
                    </div>
                </div>
            </div>
            
            <!-- Group Images Config -->
            <div style="background:white; padding:20px; border-radius:8px; box-shadow:var(--shadow-sm); margin-top:20px;">
                <h3>รูปภาพหมวดหมู่สินค้า</h3>
                <div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(120px, 1fr)); gap:15px; margin-top:15px;">
                    ${(() => {
                const products = DB.getProducts();
                const groups = [...new Set(products.map(p => p.group).filter(g => g))]; // Unique Groups
                const groupImages = DB.getGroupImages();

                if (groups.length === 0) return '<div style="color:#999; grid-column:1/-1;">ยังไม่มีหมวดหมู่สินค้า (สร้างสินค้าและระบุหมวดหมู่ก่อน)</div>';

                return groups.map(g => {
                    const img = groupImages[g];
                    return `
                                <div style="text-align:center; border:1px solid #eee; padding:10px; border-radius:8px;">
                                    <div style="font-weight:bold; margin-bottom:5px; font-size:14px;">${g}</div>
                                    <div id="preview-group-${g}" style="width:100px; height:100px; background:#f9f9f9; margin:0 auto; display:flex; align-items:center; justify-content:center; overflow:hidden; border-radius:4px; border:1px solid #ddd;">
                                        ${img ? `<img src="${img}" style="width:100%; height:100%; object-fit:cover;">` : '<span class="material-symbols-rounded" style="font-size:32px; color:#ccc;">image</span>'}
                                    </div>
                                    <div style="display:flex; justify-content:center; gap:5px; margin-top:10px;">
                                        <input type="file" id="upload-group-${g}" accept="image/*" style="display:none;" onchange="App.handleGroupImageUpload(this, '${g}')">
                                        <button class="secondary-btn" onclick="document.getElementById('upload-group-${g}').click()" style="padding:5px 10px; font-size:12px;">
                                            <span class="material-symbols-rounded" style="font-size:16px;">upload</span>
                                        </button>
                                        ${img ? `
                                            <button class="icon-btn dangerous" onclick="App.removeGroupImage('${g}')" style="width:30px; height:30px; border:1px solid #ffcdd2;">
                                                <span class="material-symbols-rounded" style="font-size:16px;">delete</span>
                                            </button>
                                        ` : ''}
                                    </div>
                                </div>
                            `;
                }).join('');
            })()}
                </div>
            </div>

            <!-- Printer Config -->
            <div style="background:white; padding:20px; border-radius:8px; box-shadow:var(--shadow-sm); margin-top:20px;">
                <h3>ตั้งค่าใบเสร็จ (80mm / 58mm)</h3>
                <!-- Responsive Grid: Stacks on mobile, Side-by-side on desktop -->
                <div style="display:flex; flex-wrap:wrap; gap:20px; margin-top:15px;">
                    <!-- Logo Upload -->
                    <div class="receipt-image-setting">
                        <label>โลโก้ร้าน (หัวบิล)</label>
                        <div style="display:flex; gap:10px; align-items:center; margin-top:5px;">
                            <div id="preview-logo" style="width:80px; height:80px; background:#eee; border-radius:8px; overflow:hidden; display:flex; align-items:center; justify-content:center; border:1px solid #ddd;">
                                ${settings.logo ? `<img src="${settings.logo}" style="width:100%; height:100%; object-fit:contain;">` : '<span style="color:#ccc; font-size:12px;">No Logo</span>'}
                            </div>
                            <div style="flex:1; display:flex; gap:10px; align-items:center;">
                                <input type="file" id="set-logo-input" accept="image/*" style="display:none;" onchange="App.handleImagePreview(this, 'preview-logo')">
                                <button class="secondary-btn" onclick="document.getElementById('set-logo-input').click()" style="height:40px; min-width:40px; padding:0 15px; display:flex; align-items:center; justify-content:center; gap:5px;">
                                    <span class="material-symbols-rounded">folder_open</span> เลือกรูป
                                </button>
                                <button class="icon-btn dangerous" onclick="App.clearImage('logo')" style="height:40px; width:40px; display:flex; align-items:center; justify-content:center; border:1px solid #ffcdd2;">
                                    <span class="material-symbols-rounded">delete</span>
                                </button>
                            </div>
                        </div>
                    </div>
                    
                    <!-- QR Upload -->
                    <div class="receipt-image-setting">
                        <label>QR Code รับเงิน (ท้ายบิล)</label>
                        <div style="display:flex; gap:10px; align-items:center; margin-top:5px;">
                            <div id="preview-qr" style="width:80px; height:80px; background:#eee; border-radius:8px; overflow:hidden; display:flex; align-items:center; justify-content:center; border:1px solid #ddd;">
                                ${settings.qrCode ? `<img src="${settings.qrCode}" style="width:100%; height:100%; object-fit:contain;">` : '<span style="color:#ccc; font-size:12px;">No QR</span>'}
                            </div>
                            <div style="flex:1; display:flex; gap:10px; align-items:center;">
                                <input type="file" id="set-qr-input" accept="image/*" style="display:none;" onchange="App.handleImagePreview(this, 'preview-qr')">
                                <button class="secondary-btn" onclick="document.getElementById('set-qr-input').click()" style="height:40px; min-width:40px; padding:0 15px; display:flex; align-items:center; justify-content:center; gap:5px;">
                                    <span class="material-symbols-rounded">folder_open</span> เลือกรูป
                                </button>
                                <button class="icon-btn dangerous" onclick="App.clearImage('qrCode')" style="height:40px; width:40px; display:flex; align-items:center; justify-content:center; border:1px solid #ffcdd2;">
                                    <span class="material-symbols-rounded">delete</span>
                                </button>
                            </div>
                        </div>
                    </div>
                </div>

                <div style="margin-top:15px; border-top:1px solid #eee; padding-top:15px;">
                     <label style="display:flex; align-items:center; gap:10px; cursor:pointer;">
                        <input type="checkbox" id="set-print-logo" ${settings.printLogo ? 'checked' : ''}>
                        พิมพ์โลโก้ที่หัวบิล (Default)
                    </label>
                    <label style="display:flex; align-items:center; gap:10px; cursor:pointer; margin-top:5px;">
                        <input type="checkbox" id="set-print-qr" ${settings.printQr ? 'checked' : ''}>
                        พิมพ์ QR Code ที่ท้ายบิล (Default)
                    </label>
                    <label style="display:flex; align-items:center; gap:10px; margin-top:10px;">
                        เว้นบรรทัดท้ายบิล (สำหรับฉีก/ตัด)
                        <input type="number" id="set-printer-feed" value="${settings.printerFeedLines !== undefined ? settings.printerFeedLines : 5}" min="0" max="50" style="width:60px; padding:5px; font-size:16px; text-align:center; border:1px solid #ddd; border-radius:4px;">
                        <span style="font-size:12px; color:#888;">บรรทัด</span>
                    </label>
                </div>
                
                <button class="primary-btn" onclick="App.savePrinterSettings()" style="margin-top:15px;">บันทึกตั้งค่าเครื่องพิมพ์</button>
            </div>
            <div style="margin-top:40px; text-align:center;">
                 <p style="color:#999; font-size:12px;">Grocery POS v${App.VERSION}</p>
                 <p style="color:#ccc; font-size:10px;">ID: ${new Date().getTime().toString().slice(-6)}</p>
                 <button onclick="window.location.reload(true)" style="margin-top:10px; background:none; border:1px solid #eee; padding:5px 10px; border-radius:4px; color:#999; font-size:10px;">
                    Force Update / Refresh
                 </button>
            </div>
        `;
    },

    saveStoreName: () => {
        const name = document.getElementById('set-store-name').value;
        const address = document.getElementById('set-address').value;
        const phone = document.getElementById('set-phone').value;

        if (!name) {
            App.alert('กรุณาใส่ชื่อร้าน');
            return;
        }

        App.checkPin(async () => {
            const settings = DB.getSettings();
            settings.storeName = name;
            settings.address = address;
            settings.phone = phone;
            await DB.saveSettings(settings);

            await App.alert('บันทึกข้อมูลร้านและซิงก์ Firebase เรียบร้อยแล้ว!');
            App.renderSettingsView(document.getElementById('view-container'));
        });
    },

    runStorageCleanup: async () => {
        if (!await App.confirm('⚠️ ยืนยันการบีบอัดรูปภาพเก่า?\n\nระบบจะทำการย่อขนาดรูปภาพสินค้าทั้งหมดเพื่อเพิ่มพื้นที่จัดเก็บ ข้อมูลอื่นๆ จะยังอยู่ครบถ้วน\n(แนะนำให้ Download Backup เก็บไว้ก่อนเพื่อความปลอดภัย)')) return;

        const progressDiv = document.getElementById('cleanup-progress');
        if (progressDiv) {
            progressDiv.style.display = 'block';
            progressDiv.style.color = 'var(--primary-color)';
        }
        
        try {
            const count = await DB.recompressAllProducts((current, total) => {
                if (progressDiv) progressDiv.textContent = `กำลังดำเนินการ: ${current} / ${total} รายการ... ${Math.round((current/total)*100)}%`;
            });

            App.state.products = DB.getProducts(); // Refresh 
            
            if (progressDiv) {
                progressDiv.style.color = 'var(--success-color)';
                progressDiv.textContent = `✨ สำเร็จ! บีบอัดไปทั้งหมด ${count} รูปภาพ พื้นที่ว่างเพิ่มขึ้นแล้ว`;
            }
            
            setTimeout(async () => {
                await App.alert(`🎉 ขยายพื้นที่สำเร็จ!\nบีบอัดรูปภาพสินค้าไปทั้งหมด ${count} รายการ\nท่านสามารถเพิ่มสินค้าและรูปภาพใหม่ได้ทันทีครับ`);
                if (progressDiv) progressDiv.style.display = 'none';
            }, 500);
        } catch (err) {
            console.error('Cleanup Error:', err);
            await App.alert('เกิดข้อผิดพลาดระหว่างการบีบอัด');
            if (progressDiv) progressDiv.style.display = 'none';
        }
    },


    changePin: () => {
        const newPin = document.getElementById('set-new-pin').value;
        if (!/^\d{4}$/.test(newPin)) {
            App.alert('รหัสผ่านต้องเป็นตัวเลข 4 หลัก');
            return;
        }
        App.checkPin(async () => {
            await DB.saveSettings({ pin: newPin });
            await App.alert('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว!');
        });
    },

    backupData: () => {
        const data = DB.exportData();
        const blob = new Blob([data], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `backup_pos_${new Date().toISOString().slice(0, 10)}.json`;
        a.click();
    },

    uploadProductsToFirebase: async (event) => {
        if (typeof dbFirestore === 'undefined' || !dbFirestore) {
            App.alert("ไม่พบการตั้งค่า Firebase กรุณาตรวจสอบ db.js");
            return;
        }
        // Check if user is logged in first
        if (!DB.currentUser) {
            App.alert("กรุณาล็อกอินก่อนทำการอัปโหลดข้อมูลครับ");
            return;
        }
        if (!confirm("ยืนยันส่งเฉพาะจำนวนสต็อกทั้งหมดจากเครื่องนี้ไป Firebase? ข้อมูลชื่อ ราคา และรูปสินค้าจะไม่ถูกส่ง")) return;
        
        const originalBtnText = event.target.innerText;
        event.target.innerText = 'กำลังอัปโหลด...';
        event.target.disabled = true;

        try {
            const products = DB.getProducts();
            let count = 0;
            // Batch writes could be faster, but loop is simple and reliable for <500 items
            const batch = dbFirestore.batch();
            for (const p of products) {
                const stock = Number(p.stock);
                if (!Number.isFinite(stock)) throw new Error(`Invalid stock for product ${p.id}`);
                const stockRef = dbFirestore.collection(DB.STOCK_COLLECTION).doc(p.id.toString());
                batch.set(stockRef, {
                    stock,
                    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
                }, { merge: true });
                count++;
            }
            await batch.commit();
            App.alert(`ส่งจำนวนสต็อก ${count} รายการไป Firebase สำเร็จ!`);
        } catch (e) {
            console.error(e);
            App.alert("เกิดข้อผิดพลาดในการอัปโหลด: " + e.message);
        } finally {
            event.target.innerText = originalBtnText;
            event.target.disabled = false;
        }
    },

    savePrinterSettings: async () => {
        const printLogo = document.getElementById('set-print-logo').checked;
        const printQr = document.getElementById('set-print-qr').checked;
        const feedInput = document.getElementById('set-printer-feed');
        const printerFeedLines = feedInput ? parseInt(feedInput.value) || 0 : 5;

        // Handle Images
        const logoInput = document.getElementById('set-logo-input');
        const qrInput = document.getElementById('set-qr-input');

        const updates = { printLogo, printQr, printerFeedLines };

        try {
            if (logoInput.files[0]) {
                const raw = await Utils.fileToBase64(logoInput.files[0]);
                updates.logo = await Utils.compressImage(raw, 300, 0.7);
            }
            if (qrInput.files[0]) {
                const raw = await Utils.fileToBase64(qrInput.files[0]);
                updates.qrCode = await Utils.compressImage(raw, 300, 0.7);
            }

            await DB.saveSettings(updates);
            await App.alert('บันทึกตั้งค่าใบเสร็จและซิงก์ Firebase เรียบร้อยแล้ว!');
            App.renderView('settings');
        } catch (e) {
            await App.alert('เกิดข้อผิดพลาดในการบันทึกภาพ (อาจใหญ่เกินไป): ' + e.message);
        }
    },

    handleGroupImageUpload: async (input, groupName) => {
        if (input.files && input.files[0]) {
            try {
                const raw = await Utils.fileToBase64(input.files[0]);
                const compressed = await Utils.compressImage(raw, 250, 0.5);
                DB.setGroupImage(groupName, compressed);
                App.renderView('settings'); // Re-render to show new image
            } catch (err) {
                console.error('Group Upload Error:', err);
                App.alert('ไม่สามารถอัปโหลดรูปภาพหมวดหมู่ได้');
            }
        }
    },

    removeGroupImage: async (groupName) => {
        if (await App.confirm(`ลบรูปภาพหมวดหมู่ "${groupName}"?`)) {
            DB.removeGroupImage(groupName);
            App.renderView('settings');
        }
    },

    handleImagePreview: async (input, previewId) => {
        if (input.files && input.files[0]) {
            try {
                const raw = await Utils.fileToBase64(input.files[0]);
                const compressed = await Utils.compressImage(raw, 300, 0.7);
                const preview = document.getElementById(previewId);
                if (preview) {
                    preview.innerHTML = `<img src="${compressed}" style="width:100%; height:100%; object-fit:contain;">`;
                    // Note: Dataset is used during savePrinterSettings as backup if needed 
                    // though here it's mainly for display.
                    preview.dataset.base64 = compressed;
                }
            } catch (err) {
                console.error('Preview Error:', err);
                App.alert('ไม่สามารถแสดงตัวอย่างภาพได้');
            }
        }
    },

    clearImage: async (type) => {
        if (!await App.confirm('ต้องการลบรูปภาพนี้ใช่หรือไม่?')) return;

        const updates = {};
        updates[type] = null;
        await DB.saveSettings(updates);
        App.renderView('settings');
    },

    restoreData: (input) => {
        const file = input.files[0];
        if (!file) return;

        // Show Processing Overlay
        const overlay = document.createElement('div');
        overlay.id = 'import-progress-overlay';
        overlay.style = 'position:fixed; inset:0; background:rgba(255,255,255,0.9); z-index:9999; display:flex; flex-direction:column; align-items:center; justify-content:center; text-align:center; padding:20px;';
        overlay.innerHTML = `
            <div style="font-size:48px; margin-bottom:20px;">📦</div>
            <h2 style="color:var(--primary-color);">กำลังกู้คืนข้อมูล...</h2>
            <p id="import-status" style="margin-top:10px; color:#666;">กรุณารอสักครู่ ระบบกำลังนำเข้าข้อมูลสินค้า</p>
            <div id="import-progress-bar-container" style="width:200px; height:10px; background:#eee; border-radius:5px; margin-top:20px; overflow:hidden; display:none;">
                <div id="import-progress-bar" style="width:0%; height:100%; background:var(--primary-color); transition:width 0.3s;"></div>
            </div>
        `;
        document.body.appendChild(overlay);

        const reader = new FileReader();
        reader.onload = async (e) => {
            const statusEl = document.getElementById('import-status');
            const barContainer = document.getElementById('import-progress-bar-container');
            const bar = document.getElementById('import-progress-bar');

            // Use the new async importData with progress callback
            const result = await DB.importData(e.target.result, (current, total) => {
                barContainer.style.display = 'block';
                statusEl.innerHTML = `พื้นที่เก็บข้อมูลในเครื่องไม่พอ<br><b>ระบบกำลังย่อขนาดรูปภาพให้อัตโนมัติ...</b><br>(${current} / ${total} รายการ)`;
                bar.style.width = (current / total * 100) + '%';
            });

            if (result.success) {
                const correctionNote = result.correctedStocks > 0
                    ? `<br><small>ปรับสต็อกผิดปกติเป็น 0 จำนวน ${result.correctedStocks} รายการ</small>`
                    : '';
                const internalCodeNote = result.internalBarcodeProducts > 0
                    ? `<br><small>นำเข้าสินค้าไม่มีบาร์โค้ดโดยใช้รหัสภายใน ${result.internalBarcodeProducts} รายการ</small>`
                    : '';
                statusEl.innerHTML = `<span style="color:green; font-weight:bold;">✅ กู้คืนข้อมูลสำเร็จ!${correctionNote}${internalCodeNote}<br>กำลังเริ่มระบบใหม่...</span>`;
                setTimeout(() => location.reload(), 1500);
            } else {
                overlay.remove();
                await App.alert('เกิดข้อผิดพลาด: ' + result.message);
            }
        };
        reader.readAsText(file);
    },    setQuickFilter: (groupName) => {
        if (groupName === 'all') {
            App.state.searchQuery = '';
        } else {
            App.state.searchQuery = groupName;
        }
        if (App.elements.globalSearch) {
            App.elements.globalSearch.value = App.state.searchQuery;
        }
        App.renderView(App.state.currentView);
    },

    renderQuickFilterBarHtml: () => {
        const products = App.state.products || [];
        const groups = [...new Set(products.map(p => p.group).filter(g => g))];
        if (groups.length === 0) return '';
        
        const currentFilter = App.state.searchQuery || 'all';
        let chipsHtml = `<div class="quick-filter-chip ${currentFilter === 'all' ? 'active' : ''}" onclick="App.setQuickFilter('all')">ทั้งหมด</div>`;
        
        groups.forEach(g => {
            const isActive = currentFilter === g;
            chipsHtml += `<div class="quick-filter-chip ${isActive ? 'active' : ''}" onclick="App.setQuickFilter('${g}')">${g}</div>`;
        });

        return `
            <div class="quick-filter-bar" style="margin-top: 10px; margin-bottom: 10px; border-radius: 8px;">
                ${chipsHtml}
            </div>
        `;
    },

    setPOSSortMode: (mode) => {
        const settings = DB.getSettings();
        settings.posSortMode = ['no_barcode', 'popular', 'name'].includes(mode) ? mode : 'no_barcode';
        DB.saveSettings(settings);
        App.renderProductGrid();
    },

    getProductPopularity: () => {
        const counts = {};
        (DB.getSales() || []).forEach(sale => (sale.items || []).forEach(item => {
            const id = item.productId || item.id;
            if (id) counts[id] = (counts[id] || 0) + (Number(item.quantity) || 1);
        }));
        return counts;
    },

    // --- POS View ---
    renderPOSView: (container) => {
        container.innerHTML = `
            <div class="pos-header-bar">
                <h2>ขายสินค้า</h2>
                <div class="pos-toolbar">
                    <select class="pos-sort-select" aria-label="เรียงสินค้าหน้าขาย" onchange="App.setPOSSortMode(this.value)">
                        <option value="no_barcode" ${(!DB.getSettings().posSortMode || DB.getSettings().posSortMode === 'no_barcode') ? 'selected' : ''}>ไม่มีบาร์โค้ดก่อน</option>
                        <option value="popular" ${DB.getSettings().posSortMode === 'popular' ? 'selected' : ''}>ขายบ่อยก่อน</option>
                        <option value="name" ${DB.getSettings().posSortMode === 'name' ? 'selected' : ''}>ชื่อ ก-ฮ</option>
                    </select>
                    <button class="secondary-btn pos-action-btn" onclick="App.showManualEntryModal()">
                        <span class="material-symbols-rounded">edit_square</span>
                        <span>พิมพ์เอง</span>
                    </button>
                    <button class="secondary-btn pos-action-btn pos-voice-kiosk-btn" onclick="App.openVoiceKiosk()">
                        <span class="material-symbols-rounded">record_voice_over</span>
                        <span>ถามราคา</span>
                    </button>
                </div>
            </div>
            ${App.renderQuickFilterBarHtml()}
            <div class="product-grid" id="product-grid">
                <!-- Products will be injected here -->
            </div>
        `;
        App.renderProductGrid();
    },

    renderProductGrid: () => {
        const grid = document.getElementById('product-grid');
        if (!grid) return;

        let displayProducts = [...App.state.products];
        const query = App.state.searchQuery.trim().toLowerCase();
        if (query) {
            displayProducts = displayProducts.filter(p =>
                (p.name && p.name.toLowerCase().includes(query)) ||
                (p.barcode && p.barcode.includes(query)) ||
                (p.packBarcode && p.packBarcode.includes(query)) ||
                (p.group && p.group.toLowerCase().includes(query))
            );
            displayProducts.sort((a, b) => {
                const aName = (a.name || '').toLowerCase();
                const bName = (b.name || '').toLowerCase();
                const aScore = aName === query ? 0 : aName.startsWith(query) ? 1 : 2;
                const bScore = bName === query ? 0 : bName.startsWith(query) ? 1 : 2;
                return aScore - bScore || aName.localeCompare(bName, 'th');
            });
        } else {
            const sortMode = DB.getSettings().posSortMode || 'no_barcode';
            const popularity = sortMode === 'popular' ? App.getProductPopularity() : {};
            displayProducts.sort((a, b) => {
                if (sortMode === 'popular') return (popularity[b.id] || 0) - (popularity[a.id] || 0) || (a.name || '').localeCompare(b.name || '', 'th');
                if (sortMode === 'name') return (a.name || '').localeCompare(b.name || '', 'th');
                return Number(a.hasBarcode !== false) - Number(b.hasBarcode !== false) || (a.name || '').localeCompare(b.name || '', 'th');
            });
        }

        // Aggregate by Group
        const groups = {};
        const singles = [];

        displayProducts.forEach(p => {
            if (!query && p.hasBarcode !== false && p.group) {
                if (!groups[p.group]) groups[p.group] = [];
                groups[p.group].push(p);
            } else {
                singles.push(p);
            }
        });

        // 1. Render Groups (Folders)
        const groupImages = DB.getGroupImages();

        const groupHtml = Object.keys(groups).map(groupName => {
            const items = groups[groupName];
            // Prioritize Custom Group Image -> First Item Image -> Placeholder
            const coverImage = groupImages[groupName] || items[0].image;

            return `
                <div class="product-card product-group-card" onclick="App.openVariantModal('${groupName}')">
                    <div class="product-card-media product-group-cover">
                        ${coverImage ? `<img src="${coverImage}" alt="">` : ''}
                        <div class="product-group-icon">
                            <span class="material-symbols-rounded">folder</span>
                        </div>
                    </div>
                    <div class="p-info">
                        <div class="p-name">${Utils.escapeHTML(groupName)}</div>
                        <div class="p-price">${items.length} รายการ</div>
                    </div>
                </div>
            `;
        }).join('');

        // 2. Render Singles
        const singleHtml = singles.map((p, index) => {
            let displayStock = p.stock;
            // Bundle Stock Calculation
            if (p.parentId && p.packSize) {
                const parent = App.state.products.find(x => x.id === p.parentId);
                displayStock = parent ? Math.floor(parent.stock / p.packSize) : 0;
            }

            // Days until expiry
            let badgeHtml = '';
            if (p.expiryDate) {
                const daysLeft = Math.ceil((new Date(p.expiryDate) - new Date()) / (1000 * 60 * 60 * 24));
                if (daysLeft <= 0) badgeHtml += '<div class="stock-badge dangerous" style="top:25px;">Expired!</div>';
                else if (daysLeft <= 7) badgeHtml += '<div class="stock-badge dangerous" style="top:25px;">Exp: 7d</div>';
                else if (daysLeft <= 30) badgeHtml += '<span class="material-symbols-rounded" style="position:absolute; top:5px; right:5px; color:#ffc107; background:white; border-radius:50%; padding:2px;">history_toggle_off</span>';
            }

            // Tags
            if (p.tags && p.tags.includes('promo')) {
                badgeHtml += '<div class="stock-badge" style="background:var(--danger-color); top:5px; left:5px; right:auto;">🔥 Promo</div>';
            }

            let sectionHeader = '';
            if (!query && p.hasBarcode === false && index === 0) {
                sectionHeader = '<div class="product-grid-section"><span class="material-symbols-rounded">touch_app</span> สินค้าไม่มีบาร์โค้ด · แตะเพื่อขาย</div>';
            } else if (!query && p.hasBarcode !== false && index > 0 && singles[index - 1].hasBarcode === false) {
                sectionHeader = '<div class="product-grid-section">สินค้าอื่น</div>';
            }

            return `${sectionHeader}
            <div class="product-card" onclick="App.addToCart(App.state.products.find(x => x.id === '${p.id}'))" style="${p.tags && p.tags.includes('promo') ? 'border:2px solid var(--danger-color);' : ''}">
                ${p.hasBarcode === false ? '<div class="stock-badge no-barcode">แตะขาย · ไม่มีบาร์โค้ด</div>' : ''}
                ${displayStock <= 5 ? '<div class="stock-badge low">Low Stock</div>' : ''}
                ${badgeHtml}
                <div class="product-card-media">
                    ${p.image ? `<img src="${p.image}" alt="">` : '<span class="material-symbols-rounded product-card-placeholder">image</span>'}
                </div>
                <div class="p-info">
                    <div class="p-name">${Utils.escapeHTML(p.name)}</div>
                    <div class="p-price">${Utils.formatCurrency(p.price)}</div>
                    <div class="p-stock">${displayStock} ${p.unitLabel || 'ชิ้น'}</div>
                    ${p.unitsPerBox > 1 ? `
                    <div style="font-size:10px; color:#888; text-align:center; margin-top:2px;">
                        ${App.formatStockBreakdown(p, displayStock)}
                    </div>
                    ` : p.wholesaleQty > 0 ? `
                    <div style="font-size:10px; color:#888; text-align:center; margin-top:2px;">
                        (${Math.floor(displayStock / p.wholesaleQty)} ลัง ${displayStock % p.wholesaleQty} ชิ้น)
                    </div>
                    ` : ''}
                </div>
            </div>
            `;
        }).join('');

        grid.innerHTML = singleHtml + groupHtml;
    },

    // --- Stock View ---
    getOpenTableReservedMap: () => {
        const map = {};
        const tables = DB.getTables ? DB.getTables() : [];
        const parked = DB.getParkedCarts ? DB.getParkedCarts() : [];
        tables.forEach(t => {
            if (!t.billId) return;
            const bill = parked.find(b => String(b.id) === String(t.billId));
            if (!bill || !Array.isArray(bill.items)) return;
            const tLabel = bill.note || t.name;
            bill.items.forEach(it => {
                const pid = String(it.parentId && it.packSize ? it.parentId : it.id);
                const qty = it.parentId && it.packSize ? (Number(it.qty) || 0) * it.packSize : (Number(it.qty) || 0);
                if (!pid || qty <= 0) return;
                if (!map[pid]) map[pid] = { qty: 0, tables: [], name: it.name || '' };
                map[pid].qty += qty;
                if (!map[pid].tables.includes(tLabel)) map[pid].tables.push(tLabel);
            });
        });
        return map;
    },

    openStockHistoryModal: (filterSource = 'all', searchQuery = '') => {
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('table-detail-modal');
        if (!overlay || !modal) return;

        modal.classList.add('table-pad-modal');
        modal.style.maxWidth = '680px';

        let logs = typeof DB.getStockLogs === 'function' ? DB.getStockLogs() : [];
        // Fallback: if no dedicated stock logs yet, derive recent deductions from latest sales
        if (logs.length === 0 && typeof DB.getSales === 'function') {
            const products = App.state.products || DB.getProducts();
            const recentSales = DB.getSales().slice().reverse().slice(0, 40);
            const derived = [];
            recentSales.forEach(s => {
                const at = s.closedAt || (s.date ? new Date(s.date).getTime() : Date.now());
                const src = s.orderType || 'walk_in';
                const note = s.note || s.tableName || s.customerSnapshot?.name || '';
                (s.items || []).forEach(it => {
                    const pid = it.parentId && it.packSize ? it.parentId : it.id;
                    const qty = it.parentId && it.packSize ? (Number(it.qty) || 0) * it.packSize : (Number(it.qty) || 0);
                    const prod = products.find(p => String(p.id) === String(pid));
                    if (qty > 0) {
                        derived.push({
                            at,
                            productId: pid,
                            productName: prod ? prod.name : (it.name || 'สินค้า'),
                            delta: -qty,
                            before: null,
                            after: prod ? prod.stock : null,
                            source: src,
                            billId: s.billId || s.id || '',
                            note
                        });
                    }
                });
            });
            logs = derived.slice(0, 150);
        }

        const q = String(searchQuery || '').trim().toLowerCase();
        const filtered = logs.filter(log => {
            if (filterSource === 'table' && log.source !== 'table' && log.source !== 'table_or_parked') return false;
            if (filterSource === 'walk_in' && log.source !== 'walk_in') return false;
            if (filterSource === 'delivery' && log.source !== 'delivery') return false;
            if (filterSource === 'negative' && !(typeof log.after === 'number' && log.after < 0)) return false;
            if (q) {
                const inName = (log.productName || '').toLowerCase().includes(q);
                const inNote = (log.note || '').toLowerCase().includes(q);
                const inBill = (log.billId || '').toLowerCase().includes(q);
                if (!inName && !inNote && !inBill) return false;
            }
            return true;
        });

        const srcLabel = (src, note) => {
            if (src === 'table' || src === 'table_or_parked') return `🍽️ ${note || 'โต๊ะ'}`;
            if (src === 'delivery') return `🛵 ${note || 'ออเดอร์ส่ง'}`;
            return `🛒 ${note || 'หน้าร้าน'}`;
        };

        const rowsHtml = filtered.length > 0 ? filtered.slice(0, 100).map(log => {
            const dt = new Date(log.at || Date.now()).toLocaleString('th-TH', {
                day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit'
            });
            const isMinus = (Number(log.delta) || 0) < 0;
            const deltaText = isMinus ? `${log.delta}` : `+${log.delta}`;
            const afterNeg = typeof log.after === 'number' && log.after < 0;
            const stockTransition = (typeof log.before === 'number' && typeof log.after === 'number')
                ? `คงเหลือ ${log.before} → <strong style="color:${afterNeg ? '#dc2626' : '#0f172a'};">${log.after}</strong>`
                : (typeof log.after === 'number' ? `ปัจจุบันเหลือ <strong style="color:${afterNeg ? '#dc2626' : '#0f172a'};">${log.after}</strong>` : '');

            return `
                <div style="background:#fff; border:1px solid #e2e8f0; border-left:4px solid ${isMinus ? '#ef4444' : '#16a34a'}; border-radius:10px; padding:8px 10px; display:flex; align-items:center; justify-content:space-between; gap:8px;">
                    <div style="min-width:0; flex:1;">
                        <div style="font-size:14px; font-weight:800; color:#0f172a; line-height:1.25;">${Utils.escapeHTML(log.productName || 'สินค้า')}</div>
                        <div style="font-size:11.5px; color:#64748b; margin-top:2px; display:flex; flex-wrap:wrap; gap:6px; align-items:center;">
                            <span style="background:#f1f5f9; color:#334155; padding:1px 6px; border-radius:99px; font-weight:700;">${Utils.escapeHTML(srcLabel(log.source, log.note))}</span>
                            <span>🕒 ${dt} น.</span>
                        </div>
                        ${stockTransition ? `<div style="font-size:11.5px; color:#475569; margin-top:2px;">📦 ${stockTransition}</div>` : ''}
                    </div>
                    <div style="flex-shrink:0; font-size:18px; font-weight:900; padding:4px 10px; border-radius:9px; background:${isMinus ? '#fee2e2' : '#dcfce7'}; color:${isMinus ? '#b91c1c' : '#15803d'};">
                        ${deltaText}
                    </div>
                </div>
            `;
        }).join('') : `
            <div style="text-align:center; padding:32px 12px; color:#64748b; background:#fff; border-radius:12px; border:1px dashed #cbd5e1;">
                <span class="material-symbols-rounded" style="font-size:40px; opacity:0.45; display:block; margin-bottom:6px;">inventory_2</span>
                ยังไม่มีประวัติการตัดสต็อกในเงื่อนไขนี้
            </div>
        `;

        const pillBtn = (key, label) => `
            <button type="button" onclick="App.openStockHistoryModal('${key}', document.getElementById('stock-log-search')?.value || '')"
                style="padding:5px 10px; border-radius:99px; font-size:12px; font-weight:800; border:1px solid ${filterSource === key ? '#0f172a' : '#cbd5e1'}; background:${filterSource === key ? '#0f172a' : '#fff'}; color:${filterSource === key ? '#fff' : '#334155'}; cursor:pointer; white-space:nowrap;">
                ${label}
            </button>
        `;

        const reservedMap = App.getOpenTableReservedMap();
        const reservedEntries = Object.entries(reservedMap);
        const onTableBannerHtml = reservedEntries.length > 0 ? `
            <div style="background:#fffbeb; border:1.5px solid #f59e0b; border-radius:10px; padding:8px 10px; margin-bottom:10px; font-size:12px; color:#92400e;">
                <div style="font-weight:800; margin-bottom:4px;">🍽️ กำลังอยู่บนโต๊ะ (ยังไม่เช็คบิลตัดสต็อก):</div>
                <div style="display:flex; flex-wrap:wrap; gap:5px;">
                    ${reservedEntries.map(([pid, info]) => {
                        const prod = (App.state.products || []).find(p => String(p.id) === String(pid));
                        const pName = prod ? prod.name : info.name;
                        const shelfLeft = prod ? ((Number(prod.stock) || 0) - info.qty) : null;
                        return `<span style="background:#fff; border:1px solid #fcd34d; border-radius:7px; padding:2px 7px; font-weight:700;">${Utils.escapeHTML(pName)} <strong>×${info.qty}</strong>${shelfLeft !== null ? ` <small style="color:#64748b;">(บนชั้นเหลือ ${shelfLeft})</small>` : ''}</span>`;
                    }).join('')}
                </div>
            </div>
        ` : '';

        modal.innerHTML = `
            <div class="table-pad-header">
                <div style="flex:1; min-width:0;">
                    <div style="font-size:17px; font-weight:900; color:#0f172a; display:flex; align-items:center; gap:6px;">
                        <span class="material-symbols-rounded">history</span>
                        ประวัติการตัดสต็อกล่าสุด
                    </div>
                    <div style="font-size:11.5px; color:#64748b;">แสดงล่าสุด ${Math.min(filtered.length, 100)} รายการ (รวมทั้งหมด ${filtered.length})</div>
                </div>
                <button type="button" class="icon-btn" onclick="App.closeModals()" style="background:#fff; border:1px solid #cbd5e1; border-radius:50%; width:36px; height:36px;">
                    <span class="material-symbols-rounded">close</span>
                </button>
            </div>
            <div class="table-pad-body">
                ${onTableBannerHtml}
                <div style="display:flex; gap:6px; overflow-x:auto; padding-bottom:6px; margin-bottom:8px;">
                    ${pillBtn('all', 'ทั้งหมด')}
                    ${pillBtn('table', '🍽️ โต๊ะ')}
                    ${pillBtn('walk_in', '🛒 หน้าร้าน')}
                    ${pillBtn('delivery', '🛵 ส่ง')}
                    ${pillBtn('negative', '🔴 ติดลบ')}
                </div>
                <input id="stock-log-search" type="search" value="${Utils.escapeHTML(searchQuery || '')}"
                    placeholder="🔍 ค้นหาชื่อสินค้า หรือชื่อโต๊ะ..."
                    oninput="App.openStockHistoryModal('${filterSource}', this.value)"
                    style="width:100%; padding:8px 11px; font-size:13.5px; border:1.5px solid #cbd5e1; border-radius:10px; margin-bottom:10px; box-sizing:border-box;">
                <div style="display:flex; flex-direction:column; gap:7px;">
                    ${rowsHtml}
                </div>
            </div>
        `;

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
        const searchEl = document.getElementById('stock-log-search');
        if (searchEl && searchQuery) {
            searchEl.focus();
            searchEl.setSelectionRange(searchEl.value.length, searchEl.value.length);
        }
    },

    renderStockView: (container) => {
        const { products } = App.getFilteredStock();

        // Calculate Totals (Global)
        const allProducts = App.state.products;
        const totalCostValue = allProducts.reduce((sum, p) => sum + (p.stock * (p.cost || 0)), 0);
        const totalSalesValue = allProducts.reduce((sum, p) => sum + (p.stock * p.price), 0);
        const totalItems = allProducts.reduce((sum, p) => sum + p.stock, 0);
        const lowStockCount = allProducts.filter(p => p.stock <= 5).length;
        const existingGroups = [...new Set(allProducts.map(p => p.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'th'));
        const selectedCount = App.state.selectedStockProductIds.length;

        container.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center;">
                <h2>จัดการสต็อก</h2>
                <div style="text-align:right; display:flex; gap:10px; align-items:center; flex-wrap:wrap; justify-content:flex-end;">
                    <button class="secondary-btn" onclick="App.openStockHistoryModal()" style="display:flex; align-items:center; gap:5px; padding:10px 14px; background:#0f172a; color:#fff; border-color:#0f172a;">
                        <span class="material-symbols-rounded" style="font-size:18px;">history</span> ประวัติตัดสต็อก
                    </button>
                    <button class="secondary-btn ${App.state.stockBulkMode ? 'bulk-mode-active' : ''}" onclick="App.requestToggleStockBulkMode()" style="display:flex; align-items:center; gap:5px; padding:10px 15px;">
                        <span class="material-symbols-rounded" style="font-size:18px;">checklist</span> ${App.state.stockBulkMode ? 'ออกจากโหมดจัดหมวด' : 'จัดหมวดหลายรายการ'}
                    </button>
                    <button class="secondary-btn" onclick="App.printProductCatalog()" style="display:flex; align-items:center; gap:5px; padding: 10px 15px;">
                        <span class="material-symbols-rounded" style="font-size:18px;">print</span> แคตตาล็อค
                    </button>
                    <button class="primary-btn" onclick="App.openProductModal()">+ เพิ่มสินค้า</button>
                </div>
            </div>
            ${App.renderQuickFilterBarHtml()}
            
            <div style="display:grid; grid-template-columns:repeat(auto-fit, minmax(150px, 1fr)); gap:10px; margin-top:15px;">
                 <div onclick="App.setStockTab('all')" style="background:white; padding:15px; border-radius:8px; box-shadow:var(--shadow-sm); cursor:pointer;">
                    <div style="font-size:12px; color:#666;">จำนวนชิ้นรวม</div>
                    <div style="font-weight:bold; font-size:18px;">${totalItems}</div>
                 </div>
                 <div onclick="App.setStockTab('low')" style="background:white; padding:15px; border-radius:8px; box-shadow:var(--shadow-sm); cursor:pointer;">
                    <div style="font-size:12px; color:#666;">สินค้าใกล้หมด</div>
                    <div style="font-weight:bold; font-size:18px; color:${lowStockCount > 0 ? 'var(--danger-color)' : 'black'};">${lowStockCount}</div>
                 </div>
                 <div style="background:white; padding:15px; border-radius:8px; box-shadow:var(--shadow-sm);">
                    <div style="font-size:12px; color:#666;">ทุนรวม (Cost)</div>
                    <div style="font-weight:bold; font-size:18px; color:var(--neutral-900);">${Utils.formatCurrency(totalCostValue)}</div>
                 </div>
                 <div style="background:white; padding:15px; border-radius:8px; box-shadow:var(--shadow-sm); border:1px solid var(--primary-color);">
                    <div style="font-size:12px; color:var(--primary-color);">มูลค่าขาย (Sales)</div>
                    <div style="font-weight:bold; font-size:18px; color:var(--primary-color);">${Utils.formatCurrency(totalSalesValue)}</div>
                 </div>
            </div>

            <!-- Tabs -->
            <div class="filter-bar" style="margin-top:20px;">
                <button class="filter-btn ${App.state.stockTab === 'all' ? 'active' : ''}" onclick="App.setStockTab('all')">ทั้งหมด</button>
                <button class="filter-btn ${App.state.stockTab === 'low' ? 'active' : ''}" onclick="App.setStockTab('low')">ใกล้หมด (Low)</button>
                <button class="filter-btn ${App.state.stockTab === 'new' ? 'active' : ''}" onclick="App.setStockTab('new')">มาใหม่ (New)</button>
                <button class="filter-btn ${App.state.stockTab === 'groups' ? 'active' : ''}" onclick="App.setStockTab('groups')" ${App.state.stockBulkMode ? 'disabled title="ออกจากโหมดจัดหมวดก่อน"' : ''}>แยกหมวดหมู่</button>
            </div>

            <!-- Audit Filter & Sort Controls (Clean 2-column bar, remembered automatically) -->
            <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:10px; align-items:center;">
                ${(() => {
                    const noCostCount = allProducts.filter(p => !(Number(p.cost) > 0)).length;
                    const negProfitCount = allProducts.filter(p => Number(p.cost) > 0 && Number(p.cost) > Number(p.price)).length;
                    const curAudit = App.state.stockAuditFilter || 'all';
                    return `
                        <select id="stock-audit-select" onchange="App.setStockAuditFilter(this.value)" style="flex:1 1 180px; padding:9px 12px; border-radius:10px; border:1px solid ${curAudit !== 'all' ? '#f59e0b' : '#cbd5e1'}; background:${curAudit !== 'all' ? '#fffbeb' : '#fff'}; font-size:13.5px; font-weight:600; color:#1e293b;">
                            <option value="all" ${curAudit === 'all' ? 'selected' : ''}>🔍 เช็กข้อมูล: แสดงทั้งหมด</option>
                            <option value="noCost" ${curAudit === 'noCost' ? 'selected' : ''}>⚠️ ยังไม่ใส่ต้นทุน / ทุน = 0 (${noCostCount})</option>
                            <option value="negProfit" ${curAudit === 'negProfit' ? 'selected' : ''}>🚨 กำไรติดลบ / ทุน > ขาย (${negProfitCount})</option>
                        </select>
                    `;
                })()}
                <select id="stock-sort-select" onchange="App.setStockSortSelect(this.value)" style="flex:1 1 200px; padding:9px 12px; border-radius:10px; border:1px solid #cbd5e1; background:#fff; font-size:13.5px; font-weight:600; color:#1e293b;">
                    ${(() => {
                        const cur = `${App.state.stockSort.column}:${App.state.stockSort.direction}`;
                        const opts = [
                            ['name:asc', '↕ เรียง: ชื่อสินค้า (ก-ฮ)'],
                            ['stock:desc', '↕ เรียง: สต็อก มาก ➔ น้อย'],
                            ['stock:asc', '↕ เรียง: สต็อก น้อย ➔ มาก'],
                            ['costValue:desc', '↕ เรียง: มูลค่าทุนรวม มาก ➔ น้อย'],
                            ['costValue:asc', '↕ เรียง: มูลค่าทุนรวม น้อย ➔ มาก'],
                            ['salesValue:desc', '↕ เรียง: มูลค่าขายรวม มาก ➔ น้อย'],
                            ['salesValue:asc', '↕ เรียง: มูลค่าขายรวม น้อย ➔ มาก'],
                            ['cost:desc', '↕ เรียง: ต้นทุน/ชิ้น สูง ➔ ต่ำ'],
                            ['price:desc', '↕ เรียง: ราคาขาย สูง ➔ ต่ำ'],
                            ['price:asc', '↕ เรียง: ราคาขาย ต่ำ ➔ สูง'],
                            ['updatedAt:desc', '↕ เรียง: อัปเดตล่าสุด']
                        ];
                        return opts.map(([v, label]) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${label}</option>`).join('');
                    })()}
                </select>
            </div>

            ${App.state.stockBulkMode ? `
                <div class="bulk-category-ribbon" role="region" aria-label="เครื่องมือจัดหมวดหลายรายการ">
                    <div class="bulk-category-summary">
                        <span class="material-symbols-rounded">library_add_check</span>
                        <strong id="bulk-selected-count">เลือกแล้ว ${selectedCount} รายการ</strong>
                        <button type="button" onclick="App.selectAllFilteredStock(true)">เลือกที่แสดงทั้งหมด</button>
                        <button type="button" onclick="App.selectAllFilteredStock(false)">ล้างการเลือก</button>
                    </div>
                    <div class="bulk-category-actions">
                        <label for="bulk-category-input">ย้ายไปหมวด</label>
                        <input id="bulk-category-input" list="bulk-category-list" placeholder="เลือกหรือพิมพ์หมวดใหม่">
                        <datalist id="bulk-category-list">${existingGroups.map(group => `<option value="${Utils.escapeHTML(group)}">`).join('')}</datalist>
                        <button type="button" class="primary-btn bulk-category-apply" onclick="App.applyBulkCategory(false)" ${selectedCount ? '' : 'disabled'}>ย้ายหมวด</button>
                        <button type="button" class="secondary-btn bulk-category-apply" onclick="App.applyBulkCategory(true)" ${selectedCount ? '' : 'disabled'}>เอาออกจากหมวด</button>
                    </div>
                    <small>คำสั่งนี้เปลี่ยนเฉพาะหมวดหมู่ ไม่แตะราคา สต็อก หรือบาร์โค้ด</small>
                </div>
            ` : ''}

            <div style="margin-top:10px; overflow-x:auto;">
                ${App.state.stockTab === 'groups' ? App.renderStockGroups(products) : App.renderStockTable(products)}
            </div>
        `;
    },

    setStockTab: (tab) => {
        App.state.stockTab = tab;
        App.renderView('stock');
    },

    // --- Dedicated Price Check / Price List View ---
    setPriceListGroup: (group) => {
        App.state.priceListGroup = group;
        App.state.priceListIndex = 0;
        App.renderView('price-list');
    },

    setPriceListLayout: (layout) => {
        App.state.priceListLayout = layout;
        try { localStorage.setItem('pos_price_list_layout', layout); } catch (_) {}
        App.renderView('price-list');
    },

    setPriceListSearch: (val) => {
        App.state.priceListSearch = val || '';
        App.state.priceListIndex = 0;
        const container = App.elements.viewContainer;
        if (container && App.state.currentView === 'price-list') {
            App.renderPriceListBody();
        }
    },

    stepPriceListSingle: (delta) => {
        const items = App.getFilteredPriceListProducts();
        if (!items.length) return;
        App.state.priceListIndex = (App.state.priceListIndex + delta + items.length) % items.length;
        App.renderPriceListBody();
    },

    openImageZoomModal: (src, title = '') => {
        if (!src) return;
        document.getElementById('image-zoom-overlay')?.remove();
        let scale = 1;
        let posX = 0;
        let posY = 0;
        const overlay = document.createElement('div');
        overlay.id = 'image-zoom-overlay';
        overlay.style.cssText = 'position:fixed; inset:0; z-index:2147483500; background:rgba(0,0,0,0.92); display:flex; flex-direction:column; align-items:center; justify-content:center; padding:12px; touch-action:none;';
        overlay.innerHTML = `
            <div style="position:fixed; top:12px; left:14px; right:14px; display:flex; justify-content:space-between; align-items:center; z-index:2; gap:8px;">
                <div style="color:#fff; font-weight:700; font-size:16px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${Utils.escapeHTML(title)}</div>
                <button type="button" id="btn-zoom-close" style="background:rgba(255,255,255,0.2); color:#fff; border:none; border-radius:50%; width:38px; height:38px; font-size:20px; cursor:pointer; flex-shrink:0;">✕</button>
            </div>
            <div id="zoom-stage" style="width:100%; height:75vh; display:flex; align-items:center; justify-content:center; overflow:hidden;">
                <img id="zoom-img" src="${src}" style="max-width:95%; max-height:72vh; object-fit:contain; transition:transform 0.1s ease-out; transform-origin:center center; user-select:none; -webkit-user-drag:none;">
            </div>
            <div style="position:fixed; bottom:20px; display:flex; gap:10px; background:rgba(255,255,255,0.15); padding:8px 14px; border-radius:30px; backdrop-filter:blur(6px);">
                <button type="button" id="btn-zoom-out" style="background:#fff; color:#0f172a; border:none; border-radius:20px; padding:6px 14px; font-size:16px; font-weight:800; cursor:pointer;">− ซูมออก</button>
                <button type="button" id="btn-zoom-reset" style="background:rgba(255,255,255,0.25); color:#fff; border:none; border-radius:20px; padding:6px 12px; font-size:14px; font-weight:700; cursor:pointer;">100%</button>
                <button type="button" id="btn-zoom-in" style="background:#fff; color:#0f172a; border:none; border-radius:20px; padding:6px 14px; font-size:16px; font-weight:800; cursor:pointer;">+ ซูมเข้า</button>
            </div>
        `;
        document.body.appendChild(overlay);

        const img = overlay.querySelector('#zoom-img');
        const applyTransform = () => {
            if (scale <= 1) { scale = 1; posX = 0; posY = 0; }
            if (scale > 4) scale = 4;
            img.style.transform = `translate(${posX}px, ${posY}px) scale(${scale})`;
            overlay.querySelector('#btn-zoom-reset').textContent = `${Math.round(scale * 100)}%`;
        };

        overlay.querySelector('#btn-zoom-close').onclick = () => overlay.remove();
        overlay.querySelector('#btn-zoom-in').onclick = () => { scale += 0.5; applyTransform(); };
        overlay.querySelector('#btn-zoom-out').onclick = () => { scale -= 0.5; applyTransform(); };
        overlay.querySelector('#btn-zoom-reset').onclick = () => { scale = 1; posX = 0; posY = 0; applyTransform(); };

        // Touch pinch-to-zoom & drag pan
        let lastDist = 0;
        let dragStartX = 0;
        let dragStartY = 0;
        let isDragging = false;
        const stage = overlay.querySelector('#zoom-stage');
        stage.addEventListener('touchstart', (e) => {
            if (e.touches.length === 2) {
                isDragging = false;
                lastDist = Math.hypot(
                    e.touches[0].clientX - e.touches[1].clientX,
                    e.touches[0].clientY - e.touches[1].clientY
                );
            } else if (e.touches.length === 1 && scale > 1) {
                isDragging = true;
                dragStartX = e.touches[0].clientX - posX;
                dragStartY = e.touches[0].clientY - posY;
            }
        }, { passive: true });
        stage.addEventListener('touchmove', (e) => {
            if (e.touches.length === 2 && lastDist > 0) {
                const dist = Math.hypot(
                    e.touches[0].clientX - e.touches[1].clientX,
                    e.touches[0].clientY - e.touches[1].clientY
                );
                scale = scale * (dist / lastDist);
                lastDist = dist;
                applyTransform();
            } else if (e.touches.length === 1 && isDragging && scale > 1) {
                posX = e.touches[0].clientX - dragStartX;
                posY = e.touches[0].clientY - dragStartY;
                applyTransform();
            }
        }, { passive: true });
        stage.addEventListener('touchend', () => { lastDist = 0; isDragging = false; }, { passive: true });
    },

    openPriceListSingleAt: (productId) => {
        const items = App.getFilteredPriceListProducts();
        const idx = items.findIndex(p => String(p.id) === String(productId));
        App.state.priceListIndex = idx >= 0 ? idx : 0;
        App.state.priceListLayout = 'single';
        try { localStorage.setItem('pos_price_list_layout', 'single'); } catch (_) {}
        App.renderView('price-list');
    },

    getFilteredPriceListProducts: () => {
        let items = [...App.state.products];
        const grp = App.state.priceListGroup || 'ALL';
        if (grp !== 'ALL') {
            if (grp === '__UNGROUPED__') {
                items = items.filter(p => !p.group || !p.group.trim());
            } else {
                items = items.filter(p => p.group === grp);
            }
        }
        const q = (App.state.priceListSearch || App.state.searchQuery || '').trim().toLowerCase();
        if (q) {
            items = items.filter(p =>
                (p.name && p.name.toLowerCase().includes(q)) ||
                (p.barcode && String(p.barcode).toLowerCase().includes(q)) ||
                (p.packBarcode && String(p.packBarcode).toLowerCase().includes(q)) ||
                (p.group && p.group.toLowerCase().includes(q))
            );
        }
        items.sort((a, b) => (a.name || '').localeCompare(b.name || '', 'th'));
        return items;
    },

    renderPriceListView: (container) => {
        const allProducts = App.state.products;
        const groups = [...new Set(allProducts.map(p => p.group).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'th'));
        const hasUngrouped = allProducts.some(p => !p.group || !p.group.trim());
        const layout = App.state.priceListLayout || 'grid';
        const activeGrp = App.state.priceListGroup || 'ALL';

        container.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:10px; margin-bottom:12px;">
                <h2 style="margin:0; display:flex; align-items:center; gap:6px;">
                    <span class="material-symbols-rounded" style="color:var(--primary-color);">sell</span>
                    เช็คราคาสินค้า
                </h2>
                <div style="display:inline-flex; background:#e2e8f0; padding:3px; border-radius:10px; gap:3px;">
                    <button type="button" onclick="App.setPriceListLayout('single')" style="border:none; padding:7px 12px; border-radius:8px; font-size:13px; font-weight:700; cursor:pointer; display:flex; align-items:center; gap:4px; background:${layout === 'single' ? '#fff' : 'transparent'}; color:${layout === 'single' ? 'var(--primary-color)' : '#475569'}; box-shadow:${layout === 'single' ? '0 1px 3px rgba(0,0,0,0.12)' : 'none'};">
                        <span class="material-symbols-rounded" style="font-size:18px;">crop_portrait</span> ทีละ 1
                    </button>
                    <button type="button" onclick="App.setPriceListLayout('grid')" style="border:none; padding:7px 12px; border-radius:8px; font-size:13px; font-weight:700; cursor:pointer; display:flex; align-items:center; gap:4px; background:${layout === 'grid' ? '#fff' : 'transparent'}; color:${layout === 'grid' ? 'var(--primary-color)' : '#475569'}; box-shadow:${layout === 'grid' ? '0 1px 3px rgba(0,0,0,0.12)' : 'none'};">
                        <span class="material-symbols-rounded" style="font-size:18px;">grid_view</span> ตาราง
                    </button>
                    <button type="button" onclick="App.setPriceListLayout('list')" style="border:none; padding:7px 12px; border-radius:8px; font-size:13px; font-weight:700; cursor:pointer; display:flex; align-items:center; gap:4px; background:${layout === 'list' ? '#fff' : 'transparent'}; color:${layout === 'list' ? 'var(--primary-color)' : '#475569'}; box-shadow:${layout === 'list' ? '0 1px 3px rgba(0,0,0,0.12)' : 'none'};">
                        <span class="material-symbols-rounded" style="font-size:18px;">view_list</span> ลิสต์
                    </button>
                </div>
            </div>

            <div style="display:flex; gap:8px; margin-bottom:10px;">
                <input type="search" id="price-list-search" autocomplete="off" value="${Utils.escapeHTML(App.state.priceListSearch || '')}"
                    oninput="App.setPriceListSearch(this.value)"
                    placeholder="พิมพ์ชื่อสินค้า หรือบาร์โค้ดเพื่อเช็คราคา..."
                    style="flex:1; padding:10px 14px; border:1px solid #cbd5e1; border-radius:10px; font-size:15px; background:#fff;">
            </div>

            <!-- Category Pills -->
            <div class="filter-bar" style="margin-bottom:12px; overflow-x:auto; flex-wrap:nowrap; padding-bottom:4px;">
                <button class="filter-btn ${activeGrp === 'ALL' ? 'active' : ''}" onclick="App.setPriceListGroup('ALL')">ทั้งหมด (${allProducts.length})</button>
                ${groups.map(g => {
                    const cnt = allProducts.filter(p => p.group === g).length;
                    return `<button class="filter-btn ${activeGrp === g ? 'active' : ''}" onclick="App.setPriceListGroup('${Utils.escapeHTML(g).replace(/'/g, "\\'")}')">${Utils.escapeHTML(g)} (${cnt})</button>`;
                }).join('')}
                ${hasUngrouped ? `<button class="filter-btn ${activeGrp === '__UNGROUPED__' ? 'active' : ''}" onclick="App.setPriceListGroup('__UNGROUPED__')">ไม่ระบุหมวด</button>` : ''}
            </div>

            <div id="price-list-body"></div>
        `;

        App.renderPriceListBody();
    },

    renderPriceListBody: () => {
        const body = document.getElementById('price-list-body');
        if (!body) return;
        const items = App.getFilteredPriceListProducts();
        const layout = App.state.priceListLayout || 'grid';

        if (items.length === 0) {
            body.innerHTML = `<div style="text-align:center; padding:48px 16px; color:#94a3b8; background:#fff; border-radius:14px; border:1px solid #e2e8f0;">ไม่พบสินค้าในหมวดนี้</div>`;
            return;
        }

        if (layout === 'single') {
            if (App.state.priceListIndex >= items.length) App.state.priceListIndex = 0;
            const p = items[App.state.priceListIndex];
            const unit = Utils.escapeHTML(p.unitLabel || 'ชิ้น');
            body.innerHTML = `
                <div id="price-single-card" style="max-width:460px; margin:0 auto 88px; background:#fff; border-radius:16px; padding:14px 16px; box-shadow:0 4px 16px rgba(0,0,0,0.07); border:1px solid #e2e8f0; text-align:center; touch-action:pan-y; user-select:none;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                        <span style="font-size:12px; font-weight:700; color:#64748b; background:#f1f5f9; padding:3px 10px; border-radius:20px;">${Utils.escapeHTML(p.group || 'ทั่วไป')}</span>
                        <span style="font-size:12px; color:#94a3b8;">👆 ปัดซ้าย-ขวา</span>
                        <span style="font-size:12px; font-weight:700; color:#475569;">${App.state.priceListIndex + 1} / ${items.length}</span>
                    </div>

                    <div ${p.image ? `onclick="App.openImageZoomModal(App.state.products.find(x=>String(x.id)==='${p.id}')?.image, App.state.products.find(x=>String(x.id)==='${p.id}')?.name || '')"` : ''} style="position:relative; width:136px; height:136px; margin:0 auto 10px; border-radius:12px; background:#f8fafc; border:1px solid #e2e8f0; overflow:hidden; display:flex; align-items:center; justify-content:center; ${p.image ? 'cursor:zoom-in;' : ''}">
                        ${p.image ? `<img src="${p.image}" style="width:100%; height:100%; object-fit:cover; pointer-events:none;"><span style="position:absolute; bottom:4px; right:4px; background:rgba(0,0,0,0.6); color:#fff; font-size:10px; padding:2px 6px; border-radius:10px;">🔍 ซูม</span>` : '<span class="material-symbols-rounded" style="font-size:52px; color:#cbd5e1;">inventory_2</span>'}
                    </div>

                    <h3 style="margin:0 0 4px; font-size:21px; font-weight:800; color:#0f172a; line-height:1.25;">${Utils.escapeHTML(p.name)}</h3>
                    <div style="font-size:12px; color:#64748b; margin-bottom:10px;">
                        ${p.hasBarcode === false ? 'ไม่มีบาร์โค้ด' : Utils.escapeHTML(p.barcode)}
                        ${p.location ? ` · 📍 ${Utils.escapeHTML(p.location)}` : ''}
                    </div>

                    <div style="background:#f0fdf4; border:2px solid #86efac; border-radius:12px; padding:10px 12px; margin-bottom:10px;">
                        <div style="font-size:12px; color:#15803d; font-weight:700;">ราคาขายปลีก (ต่อ${unit})</div>
                        <div style="font-size:40px; font-weight:800; color:#166534; line-height:1.1; margin-top:2px;">${Utils.formatCurrency(p.price)} <span style="font-size:17px; font-weight:600;">บาท</span></div>
                        ${p.wholesaleQty > 0 && p.wholesalePrice > 0 ? `<div style="margin-top:6px; font-size:13.5px; font-weight:700; color:#0369a1; background:#e0f2fe; padding:4px 10px; border-radius:8px; display:inline-block;">📦 ยกลัง (${p.wholesaleQty} ${unit}): ${Utils.formatCurrency(p.wholesalePrice)} บาท</div>` : ''}
                        ${p.thaiChuaiThaiPrice > 0 ? `<div style="margin-top:4px; font-size:13px; font-weight:700; color:#1d4ed8;">เป๋าตัง (60:40): ${Utils.formatCurrency(p.thaiChuaiThaiPrice)} บาท</div>` : ''}
                    </div>

                    <div style="display:flex; justify-content:center; gap:14px; font-size:13px; color:#475569; margin-bottom:10px;">
                        <span>คงเหลือ: <strong style="color:${p.stock <= 5 ? '#dc2626' : '#0f172a'};">${p.stock} ${unit}</strong></span>
                        ${p.cost ? `<span>ทุน: <strong>${Utils.formatCurrency(p.cost)}</strong></span>` : ''}
                    </div>

                    <div style="display:flex; gap:6px; justify-content:center; margin-bottom:8px;">
                        <button type="button" class="secondary-btn" onclick="App.speakProductPrice && App.speakProductPrice(App.state.products.find(x=>String(x.id)==='${p.id}'))" style="flex:1; padding:8px 6px; font-size:13px;">🔊 อ่านราคา</button>
                        <button type="button" class="secondary-btn" onclick="App.addToCart(App.state.products.find(x=>String(x.id)==='${p.id}'))" style="flex:1; padding:8px 6px; font-size:13px;">🛒 ใส่ตะกร้า</button>
                        <button type="button" class="secondary-btn" onclick="App.openProductModal('${p.id}')" style="flex:1; padding:8px 6px; font-size:13px;">✏️ แก้ไข</button>
                    </div>

                    <div style="display:grid; grid-template-columns:1fr 1fr; gap:8px;">
                        <button type="button" class="secondary-btn" onclick="App.stepPriceListSingle(-1)" style="padding:9px; font-size:14px; font-weight:700;">◀ ก่อนหน้า</button>
                        <button type="button" class="primary-btn" onclick="App.stepPriceListSingle(1)" style="padding:9px; font-size:14px; font-weight:700;">ถัดไป ▶</button>
                    </div>
                </div>
            `;

            const card = document.getElementById('price-single-card');
            if (card) {
                let startX = 0;
                let startY = 0;
                card.addEventListener('touchstart', (e) => {
                    if (!e.touches || e.touches.length !== 1) return;
                    startX = e.touches[0].clientX;
                    startY = e.touches[0].clientY;
                }, { passive: true });
                card.addEventListener('touchend', (e) => {
                    if (!e.changedTouches || e.changedTouches.length !== 1) return;
                    const dx = e.changedTouches[0].clientX - startX;
                    const dy = e.changedTouches[0].clientY - startY;
                    if (Math.abs(dx) > 45 && Math.abs(dx) > Math.abs(dy) * 1.2) {
                        if (dx < 0) {
                            App.stepPriceListSingle(1);  // ปัดซ้าย = ถัดไป
                        } else {
                            App.stepPriceListSingle(-1); // ปัดขวา = ย้อนกลับ
                        }
                    }
                }, { passive: true });
            }
            return;
        }

        if (layout === 'grid') {
            body.innerHTML = `
                <div style="display:grid; grid-template-columns:repeat(auto-fill, minmax(155px, 1fr)); gap:10px; padding-bottom:24px;">
                    ${items.map(p => `
                        <div onclick="App.openPriceListSingleAt('${p.id}')" style="background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:10px; cursor:pointer; display:flex; flex-direction:column; gap:6px; box-shadow:0 1px 3px rgba(0,0,0,0.04);">
                            <div style="height:105px; border-radius:8px; background:#f8fafc; overflow:hidden; display:flex; align-items:center; justify-content:center;">
                                ${p.image ? `<img src="${p.image}" style="width:100%; height:100%; object-fit:cover;">` : '<span class="material-symbols-rounded" style="font-size:36px; color:#cbd5e1;">inventory_2</span>'}
                            </div>
                            <div style="font-weight:700; font-size:14px; color:#0f172a; line-height:1.25; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden;">${Utils.escapeHTML(p.name)}</div>
                            <div style="margin-top:auto; display:flex; justify-content:space-between; align-items:baseline;">
                                <span style="font-size:20px; font-weight:800; color:#15803d;">${Utils.formatCurrency(p.price)}</span>
                                <span style="font-size:12px; color:${p.stock <= 5 ? '#dc2626' : '#64748b'};">เหลือ ${p.stock}</span>
                            </div>
                            ${p.wholesaleQty > 0 && p.wholesalePrice > 0 ? `<div style="font-size:11px; color:#0369a1; background:#eff6ff; padding:2px 6px; border-radius:6px;">ลัง (${p.wholesaleQty}): ${Utils.formatCurrency(p.wholesalePrice)}</div>` : ''}
                        </div>
                    `).join('')}
                </div>
            `;
            return;
        }

        // 'list' layout
        body.innerHTML = `
            <div style="background:#fff; border:1px solid #e2e8f0; border-radius:12px; overflow:hidden; margin-bottom:24px;">
                ${items.map(p => `
                    <div onclick="App.openPriceListSingleAt('${p.id}')" style="display:flex; align-items:center; gap:12px; padding:10px 14px; border-bottom:1px solid #f1f5f9; cursor:pointer;">
                        <div style="width:44px; height:44px; border-radius:8px; background:#f8fafc; overflow:hidden; flex-shrink:0; display:flex; align-items:center; justify-content:center;">
                            ${p.image ? `<img src="${p.image}" style="width:100%; height:100%; object-fit:cover;">` : '<span class="material-symbols-rounded" style="color:#cbd5e1;">inventory_2</span>'}
                        </div>
                        <div style="flex:1; min-width:0;">
                            <div style="font-weight:700; font-size:15px; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${Utils.escapeHTML(p.name)}</div>
                            <div style="font-size:12px; color:#64748b;">
                                ${Utils.escapeHTML(p.group || 'ทั่วไป')} · เหลือ <strong style="color:${p.stock <= 5 ? '#dc2626' : '#475569'};">${p.stock}</strong> ${Utils.escapeHTML(p.unitLabel || 'ชิ้น')}
                                ${p.wholesaleQty > 0 && p.wholesalePrice > 0 ? ` · ลัง(${p.wholesaleQty}): ${Utils.formatCurrency(p.wholesalePrice)}` : ''}
                            </div>
                        </div>
                        <div style="text-align:right; flex-shrink:0;">
                            <div style="font-size:20px; font-weight:800; color:#15803d;">${Utils.formatCurrency(p.price)}</div>
                            <div style="font-size:11px; color:#94a3b8;">บาท/${Utils.escapeHTML(p.unitLabel || 'ชิ้น')}</div>
                        </div>
                    </div>
                `).join('')}
            </div>
        `;
    },

    requestToggleStockBulkMode: () => {
        if (App.state.stockBulkMode) {
            App.state.stockBulkMode = false;
            App.state.selectedStockProductIds = [];
            App.renderView('stock');
            return;
        }
        App.checkPin(() => {
            App.state.stockBulkMode = true;
            App.state.stockTab = 'all';
            App.state.selectedStockProductIds = [];
            App.renderView('stock');
        });
    },

    toggleStockProductSelection: (productId, checked) => {
        const selected = new Set(App.state.selectedStockProductIds);
        if (checked) selected.add(productId);
        else selected.delete(productId);
        App.state.selectedStockProductIds = [...selected];
        document.getElementById(`stock-item-${productId}`)?.classList.toggle('stock-row-selected', checked);
        App.updateBulkCategoryRibbonState();
    },

    updateBulkCategoryRibbonState: () => {
        const count = App.state.selectedStockProductIds.length;
        const countEl = document.getElementById('bulk-selected-count');
        if (countEl) countEl.textContent = `เลือกแล้ว ${count} รายการ`;
        document.querySelectorAll('.bulk-category-apply').forEach(button => { button.disabled = count === 0; });
        const visibleIds = App.getFilteredStock().products.map(p => p.id);
        const selectAll = document.getElementById('bulk-select-all');
        if (selectAll) selectAll.checked = visibleIds.length > 0 && visibleIds.every(id => App.state.selectedStockProductIds.includes(id));
    },

    selectAllFilteredStock: (checked) => {
        const visibleIds = App.getFilteredStock().products.map(p => p.id);
        const selected = new Set(App.state.selectedStockProductIds);
        visibleIds.forEach(id => checked ? selected.add(id) : selected.delete(id));
        App.state.selectedStockProductIds = [...selected];
        App.renderView('stock');
    },

    applyBulkCategory: async (removeCategory = false) => {
        const selectedIds = new Set(App.state.selectedStockProductIds);
        if (!selectedIds.size) return App.alert('กรุณาเลือกสินค้าอย่างน้อย 1 รายการ');
        const newGroup = removeCategory ? '' : (document.getElementById('bulk-category-input')?.value || '').trim();
        if (!removeCategory && !newGroup) return App.alert('กรุณาเลือกหรือพิมพ์ชื่อหมวดหมู่');

        const targetLabel = removeCategory ? 'ไม่มีหมวดหมู่' : newGroup;
        if (!await App.confirm(`ยืนยันเปลี่ยนหมวดสินค้า ${selectedIds.size} รายการเป็น “${targetLabel}” หรือไม่?\n\nราคา สต็อก และบาร์โค้ดจะไม่เปลี่ยน`)) return;

        const result = Utils.assignCategoryToProducts(App.state.products, selectedIds, newGroup);
        App.state.products = result.products;
        const changed = result.changed;
        const syncResult = await DB.saveProductsWithCloud(App.state.products, [...selectedIds]);
        App.state.selectedStockProductIds = [];
        App.renderView('stock');
        const syncNote = syncResult.available ? `\nซิงค์ Firebase แล้ว ${syncResult.synced} รายการ` : '\nบันทึกในเครื่องแล้ว และจะซิงค์เมื่อเชื่อมต่อ Firebase';
        await App.alert(`จัดหมวดหมู่เรียบร้อย ${changed} รายการ${syncNote}`);
    },

    setStockAuditFilter: (val) => {
        App.state.stockAuditFilter = val || 'all';
        try { localStorage.setItem('pos_stock_audit_filter', App.state.stockAuditFilter); } catch (_) {}
        App.renderView('stock');
    },

    setStockSortSelect: (val) => {
        const [column, direction] = String(val || 'name:asc').split(':');
        App.state.stockSort = { column: column || 'name', direction: direction || 'asc' };
        try { localStorage.setItem('pos_stock_sort_pref', JSON.stringify(App.state.stockSort)); } catch (_) {}
        App.renderView('stock');
    },

    startStockLongPress: (productId, closeQuickSearch = false) => {
        App.cancelStockLongPress();
        App._stockLongPressTriggered = false;
        App._stockLongPressTimer = setTimeout(() => {
            App._stockLongPressTimer = null;
            App._stockLongPressTriggered = true;
            if (navigator.vibrate) { try { navigator.vibrate(30); } catch (_) {} }
            if (closeQuickSearch) {
                const panel = document.getElementById('quick-search-results');
                if (panel) panel.classList.add('hidden');
            }
            App.openProductModal(productId);
        }, 450);
    },

    cancelStockLongPress: () => {
        if (App._stockLongPressTimer) {
            clearTimeout(App._stockLongPressTimer);
            App._stockLongPressTimer = null;
        }
    },

    toggleStockSort: (column) => {
        if (App.state.stockSort.column === column) {
            // Toggle direction
            App.state.stockSort.direction = App.state.stockSort.direction === 'asc' ? 'desc' : 'asc';
        } else {
            // New column, default to desc for numbers, asc for text
            App.state.stockSort.column = column;
            App.state.stockSort.direction = (column === 'price' || column === 'stock') ? 'desc' : 'asc';
        }
        App.renderView('stock');
    },

    getFilteredStock: () => {
        let products = [...App.state.products];

        if (App.state.searchQuery) {
            const query = App.state.searchQuery.toLowerCase();
            products = products.filter(p =>
                (p.name && p.name.toLowerCase().includes(query)) ||
                (p.barcode && p.barcode.includes(query)) ||
                (p.packBarcode && p.packBarcode.includes(query)) ||
                (p.group && p.group.toLowerCase().includes(query))
            );
        }

        // 1. Filter
        switch (App.state.stockTab) {
            case 'low':
                products = products.filter(p => p.stock <= 5);
                break;
            case 'new':
                products = products.slice().reverse().slice(0, 20); // Last 20 added
                break;
            // 'all' and 'groups' use full list
        }

        // 1.5 Audit Filter
        if (App.state.stockAuditFilter === 'noCost') {
            products = products.filter(p => !(Number(p.cost) > 0));
        } else if (App.state.stockAuditFilter === 'negProfit') {
            products = products.filter(p => Number(p.cost) > 0 && Number(p.cost) > Number(p.price));
        }

        // 2. Sort
        const { column, direction } = App.state.stockSort;
        products.sort((a, b) => {
            let valA = a[column];
            let valB = b[column];

            // Handle virtual columns or specific logic
            if (column === 'name') {
                valA = (valA || '').toLowerCase();
                valB = (valB || '').toLowerCase();
            } else if (column === 'costValue') {
                valA = (Number(a.stock) || 0) * (Number(a.cost) || 0);
                valB = (Number(b.stock) || 0) * (Number(b.cost) || 0);
            } else if (column === 'salesValue') {
                valA = (Number(a.stock) || 0) * (Number(a.price) || 0);
                valB = (Number(b.stock) || 0) * (Number(b.price) || 0);
            } else if (column === 'cost' || column === 'price' || column === 'stock' || column === 'updatedAt') {
                valA = Number(valA) || 0;
                valB = Number(valB) || 0;
            }

            if (valA < valB) return direction === 'asc' ? -1 : 1;
            if (valA > valB) return direction === 'asc' ? 1 : -1;
            return 0;
        });

        return { products };
    },

    renderStockTable: (products) => {
        if (products.length === 0) return '<div style="text-align:center; padding:40px; color:#999;">ไม่พบสินค้า</div>';

        const suppliers = DB.getSuppliers();
        const sortIcon = (col) => {
            const iconClass = "material-symbols-rounded";
            if (App.state.stockSort.column !== col) return `<span class="${iconClass}" style="color:#ddd; font-size:16px; vertical-align:middle;">unfold_more</span>`;
            return App.state.stockSort.direction === 'asc'
                ? `<span class="${iconClass}" style="font-size:16px; vertical-align:middle;">arrow_upward</span>`
                : `<span class="${iconClass}" style="font-size:16px; vertical-align:middle;">arrow_downward</span>`;
        };

        const thStyle = "padding:12px; cursor:pointer; user-select:none; white-space:nowrap; vertical-align:middle;";
        const visibleIds = products.map(p => p.id);
        const allVisibleSelected = visibleIds.length > 0 && visibleIds.every(id => App.state.selectedStockProductIds.includes(id));
        const reservedMap = App.getOpenTableReservedMap();
        const mobileRowsHtml = products.map(p => {
            const res = reservedMap[String(p.id)];
            const shelfLeft = res ? ((Number(p.stock) || 0) - res.qty) : null;
            return `
            <article id="stock-mobile-${p.id}" class="stock-mobile-item ${App.state.selectedStockProductIds.includes(p.id) ? 'stock-row-selected' : ''}"
                ontouchstart="App.startStockLongPress('${p.id}')" ontouchend="App.cancelStockLongPress()" ontouchmove="App.cancelStockLongPress()" ontouchcancel="App.cancelStockLongPress()"
                onmousedown="App.startStockLongPress('${p.id}')" onmouseup="App.cancelStockLongPress()" onmouseleave="App.cancelStockLongPress()">
                ${App.state.stockBulkMode ? `<label class="stock-mobile-select"><input type="checkbox" aria-label="เลือก ${Utils.escapeHTML(p.name)}" ${App.state.selectedStockProductIds.includes(p.id) ? 'checked' : ''} onchange="App.toggleStockProductSelection('${p.id}', this.checked)"></label>` : ''}
                <div class="stock-mobile-thumb">
                    ${p.image ? `<img src="${p.image}" alt="">` : '<span class="material-symbols-rounded">inventory_2</span>'}
                </div>
                <div class="stock-mobile-main">
                    <strong>${Utils.escapeHTML(p.name)}</strong>
                    <small>${p.hasBarcode === false ? `ไม่มีบาร์โค้ด · ${Utils.escapeHTML(p.internalCode || p.barcode)}` : Utils.escapeHTML(p.barcode)}</small>
                    <div class="stock-mobile-facts">
                        <span><b>ขาย</b> ${Utils.formatCurrency(p.price)}</span>
                        <span><b>ทุน</b> ${Utils.formatCurrency(p.cost || 0)}</span>
                        <span class="${p.stock <= 5 ? 'stock-mobile-low' : ''}"><b>เหลือ</b> ${p.stock} ${Utils.escapeHTML(p.unitLabel || 'ชิ้น')}</span>
                    </div>
                    ${res ? `<div style="margin-top:4px; font-size:11.5px; font-weight:800; color:#b45309; background:#fffbeb; border:1px solid #fcd34d; border-radius:6px; padding:2px 7px; display:inline-block;">🍽️ บนโต๊ะ ${res.qty} (${Utils.escapeHTML(res.tables.join(', '))}) • บนชั้นจริง <span style="color:${shelfLeft < 0 ? '#dc2626' : '#15803d'};">${shelfLeft}</span></div>` : ''}
                    ${p.unitsPerBox > 1 ? `<small>${App.formatStockBreakdown(p)}</small>` : ''}
                </div>
                <div class="stock-mobile-actions" aria-label="จัดการ ${Utils.escapeHTML(p.name)}">
                    <button class="icon-btn" onclick="App.openProductModal('${p.id}')" title="แก้ไขสินค้า"><span class="material-symbols-rounded">edit</span></button>
                    <button class="icon-btn" onclick="App.editProductCategory('${p.id}')" title="จัดหมวดหมู่"><span class="material-symbols-rounded">folder_open</span></button>
                    <button class="icon-btn dangerous" onclick="App.deleteProduct('${p.id}')" title="ลบสินค้า"><span class="material-symbols-rounded">delete</span></button>
                </div>
            </article>
        `;
        }).join('');

        return `
            <div style="padding-bottom:20px;">
                <!-- Scroll Hint -->
                <div class="stock-scroll-hint" style="font-size:10px; color:#999; text-align:right; margin-bottom:5px; display:flex; align-items:center; justify-content:flex-end; gap:4px;">
                    <span class="material-symbols-rounded" style="font-size:12px;">arrow_forward</span> เลื่อนขวาเพื่อจัดการ
                </div>

                <div class="stock-mobile-list">${mobileRowsHtml}</div>
                <div class="stock-desktop-table" style="overflow-x:auto; -webkit-overflow-scrolling:touch; border-radius:8px; border:1px solid #eee; background:white;">
                    <table style="width:100%; min-width:600px; border-collapse:collapse; overflow:hidden;">
                    <thead>
                        <tr style="background:var(--neutral-100); text-align:left; font-size:13px; color:#666;">
                            ${App.state.stockBulkMode ? `<th style="padding:12px; width:46px;"><input id="bulk-select-all" type="checkbox" aria-label="เลือกสินค้าที่แสดงทั้งหมด" ${allVisibleSelected ? 'checked' : ''} onchange="App.selectAllFilteredStock(this.checked)"></th>` : ''}
                            <th style="${thStyle}" onclick="App.toggleStockSort('name')">
                                <div style="display:flex; align-items:center; gap:4px;">สินค้า ${sortIcon('name')}</div>
                            </th>
                            <th style="${thStyle}" onclick="App.toggleStockSort('price')">
                                <div style="display:flex; align-items:center; gap:4px;">ราคา/ทุน ${sortIcon('price')}</div>
                            </th>
                            <th style="${thStyle}" onclick="App.toggleStockSort('stock')">
                                <div style="display:flex; align-items:center; gap:4px;">สต็อก ${sortIcon('stock')}</div>
                            </th>
                            <th style="${thStyle}" onclick="App.toggleStockSort('entryDate')">
                                <div style="display:flex; align-items:center; gap:4px;">วันที่ลง ${sortIcon('entryDate')}</div>
                            </th>
                            <th style="padding:12px;">ร้านส่ง (Supplier)</th>
                            <th style="padding:12px; text-align:right;">จัดการ</th>
                        </tr>
                    </thead>
                    <tbody>
                        ${products.map(p => {
            let statusHtml = '';
            if (p.expiryDate) {
                const daysLeft = Math.ceil((new Date(p.expiryDate) - new Date()) / (1000 * 60 * 60 * 24));
                if (daysLeft <= 0) statusHtml = '<div style="font-size:10px; color:white; background:red; padding:2px 4px; border-radius:4px; display:inline-block; margin-top:2px;">Exp</div>';
                else if (daysLeft <= 7) statusHtml = `<div style="font-size:10px; color:white; background:orange; padding:2px 4px; border-radius:4px; display:inline-block; margin-top:2px;">${daysLeft}d</div>`;
            }

            // Determine Supplier
            const prices = DB.getPricesByProduct(p.id);
            let supplierName = '<span style="color:#ccc;">-</span>';
            if (prices.length > 0) {
                // Find primary (lowest cost? or just first?)
                const sId = prices[0].supplierId;
                const s = suppliers.find(x => x.id === sId);
                if (s) supplierName = `<a href="#" onclick="App.renderSupplierDetail('${s.id}')" style="color:var(--primary-color); text-decoration:none;">${s.name}</a>`;
            }

            const costAlert = !p.cost ? 'color:orange;' : '';

            return `
                                <tr id="stock-item-${p.id}" class="${App.state.selectedStockProductIds.includes(p.id) ? 'stock-row-selected' : ''}" style="border-bottom:1px solid #eee;"
                                    ontouchstart="App.startStockLongPress('${p.id}')" ontouchend="App.cancelStockLongPress()" ontouchmove="App.cancelStockLongPress()" ontouchcancel="App.cancelStockLongPress()"
                                    onmousedown="App.startStockLongPress('${p.id}')" onmouseup="App.cancelStockLongPress()" onmouseleave="App.cancelStockLongPress()">
                                    ${App.state.stockBulkMode ? `<td style="padding:12px;"><input type="checkbox" aria-label="เลือก ${Utils.escapeHTML(p.name)}" ${App.state.selectedStockProductIds.includes(p.id) ? 'checked' : ''} onchange="App.toggleStockProductSelection('${p.id}', this.checked)"></td>` : ''}
                                    <td style="padding:10px;">
                                        <div style="display:flex; align-items:center; gap:10px;">
                                            <div style="width:36px; height:36px; background:#eee; border-radius:4px; overflow:hidden; flex-shrink:0;">
                                                ${p.image ? `<img src="${p.image}" style="width:100%; height:100%; object-fit:cover;">` : ''}
                                            </div>
                                            <div style="min-width:0;">
                                                <div style="font-weight:bold; font-size:14px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${p.name}</div>
                                                <div style="font-size:11px; color:#888;">${p.hasBarcode === false ? `ไม่มีบาร์โค้ด · รหัสภายใน ${Utils.escapeHTML(p.internalCode || p.barcode)}` : Utils.escapeHTML(p.barcode)}</div>
                                                ${statusHtml}
                                            </div>
                                        </div>
                                    </td>
                                    <td style="padding:10px; font-size:13px;">
                                        <div>ขาย: ${Utils.formatCurrency(p.price)}</div>
                                        <div style="font-size:11px; color:#888; ${costAlert}">ทุน: ${p.cost ? Utils.formatCurrency(p.cost) : '0.00 (?)'}</div>
                                    </td>
                                    <td style="padding:10px;">
                                        <span style="color:${p.stock <= 5 ? 'var(--danger-color)' : 'black'}; font-weight:${p.stock <= 5 ? 'bold' : 'normal'};">
                                            ${p.stock} ${p.unitLabel || 'ชิ้น'}
                                        </span>
                                        ${p.unitsPerBox > 1 ? `
                                        <div style="font-size:11px; color:#888; margin-top:3px;">
                                            ${App.formatStockBreakdown(p)}
                                        </div>
                                        ` : p.wholesaleQty > 0 ? `
                                        <div style="font-size:11px; color:#888; margin-top:3px;">
                                            (${Math.floor(p.stock / p.wholesaleQty)} ลัง ${p.stock % p.wholesaleQty} ชิ้น)
                                        </div>
                                        ` : ''}
                                    </td>
                                    <td style="padding:10px; font-size:13px; color:#666;">
                                        ${p.entryDate ? new Date(p.entryDate).toLocaleDateString('th-TH') : '-'}
                                    </td>
                                    <td style="padding:10px; font-size:13px;">
                                        ${supplierName}
                                    </td>
                                    <td style="padding:10px; text-align:right;">
                                        <button class="icon-btn" onclick="App.openProductModal('${p.id}')" style="padding:5px;">
                                            <span class="material-symbols-rounded" style="font-size:18px;">edit</span>
                                        </button>
                                        <button class="icon-btn" onclick="App.editProductCategory('${p.id}')" style="padding:5px; color:var(--primary-color);">
                                            <span class="material-symbols-rounded" style="font-size:18px;">folder_open</span>
                                        </button>
                                        <button class="icon-btn dangerous" onclick="App.deleteProduct('${p.id}')" style="padding:5px;">
                                            <span class="material-symbols-rounded" style="font-size:18px;">delete</span>
                                        </button>
                                    </td>
                                </tr>
                            `}).join('')}
                    </tbody>
                </table>
            </div>
        `;
    },

    renderStockGroups: (products) => {
        const groups = {};
        const noGroup = [];

        products.forEach(p => {
            if (p.group) {
                if (!groups[p.group]) groups[p.group] = [];
                groups[p.group].push(p);
            } else {
                noGroup.push(p);
            }
        });

        const sortedGroups = Object.keys(groups).sort();

        return `
            <div style="display:flex; flex-direction:column; gap:20px;">
                ${sortedGroups.map(groupName => `
                    <div style="background:white; border-radius:8px; overflow:hidden; box-shadow:var(--shadow-sm);">
                        <div style="background:var(--primary-light); color:var(--primary-color); padding:10px 15px; font-weight:bold; display:flex; justify-content:space-between;">
                            <span>${groupName}</span>
                            <span>${groups[groupName].length} รายการ</span>
                        </div>
                        ${App.renderStockTable(groups[groupName]).replace('<table style="width:100%; border-collapse:collapse; background:white; border-radius:8px; overflow:hidden;">', '<table style="width:100%; border-collapse:collapse;">')} 
                        <!-- Hack to remove double container style -->
                    </div>
                `).join('')}

            </div>
        `;
    },

    // --- Product Catalog Print ---
    printProductCatalog: () => {
        const products = App.state.products.slice().sort((a, b) => {
            const groupA = a.group || 'ไม่มีหมวดหมู่';
            const groupB = b.group || 'ไม่มีหมวดหมู่';
            if (groupA < groupB) return -1;
            if (groupA > groupB) return 1;
            return a.name.localeCompare(b.name);
        });

        if (products.length === 0) {
            App.alert('ไม่มีสินค้าในสต็อก');
            return;
        }

        let printHtml = `
            <!DOCTYPE html>
            <html lang="th">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>แคตตาล็อคสินค้า</title>
                <!-- Include fonts from the main app for consistency -->
                <link href="https://fonts.googleapis.com/css2?family=Sarabun:wght@400;500;600;700&display=swap" rel="stylesheet">
                <style>
                    * { box-sizing: border-box; }
                    body { font-family: 'Sarabun', sans-serif; padding: 0; font-size: 14px; margin: 0; color: #333; background: #f8fafc; }
                    @page { size: A4 portrait; margin: 1cm; }
                    .catalog-toolbar {
                        position: sticky;
                        top: 0;
                        left: 0;
                        right: 0;
                        background: #0f172a;
                        color: #fff;
                        padding: 12px 16px;
                        display: flex;
                        align-items: center;
                        justify-content: space-between;
                        gap: 10px;
                        z-index: 9999;
                        box-shadow: 0 4px 15px rgba(0,0,0,0.25);
                    }
                    .catalog-toolbar-title {
                        font-size: 16px;
                        font-weight: 700;
                        color: #f8fafc;
                        display: flex;
                        align-items: center;
                        gap: 6px;
                    }
                    .catalog-toolbar-actions {
                        display: flex;
                        align-items: center;
                        gap: 8px;
                    }
                    .catalog-toolbar button {
                        font-family: inherit;
                        font-size: 14px;
                        font-weight: 700;
                        padding: 8px 16px;
                        border-radius: 8px;
                        border: none;
                        cursor: pointer;
                        display: inline-flex;
                        align-items: center;
                        gap: 6px;
                        transition: all 0.15s ease;
                    }
                    .btn-back {
                        background: #2563eb;
                        color: #ffffff;
                    }
                    .btn-back:active {
                        background: #1d4ed8;
                        transform: scale(0.96);
                    }
                    .btn-print {
                        background: #16a34a;
                        color: #ffffff;
                    }
                    .btn-print:active {
                        background: #15803d;
                        transform: scale(0.96);
                    }
                    .catalog-content {
                        padding: 20px;
                        max-width: 1200px;
                        margin: 0 auto;
                        background: #fff;
                        min-height: 100vh;
                    }
                    h1 { text-align: center; font-size: 24px; margin: 10px 0 20px 0; }
                    .catalog-grid { display: grid; grid-template-columns: repeat(4, 1fr); gap: 15px; }
                    .product-card { border: 1px solid #e2e8f0; padding: 10px; text-align: center; border-radius: 8px; page-break-inside: avoid; background: white; box-shadow: 0 1px 3px rgba(0,0,0,0.05); }
                    .product-image { width: 100%; height: 120px; object-fit: contain; margin-bottom: 10px; background: #fafafa; border-radius: 4px; display: block; }
                    .product-no-image { width: 100%; height: 120px; background: #f1f5f9; margin-bottom: 10px; border-radius: 4px; display: flex; align-items: center; justify-content: center; color: #94a3b8; border: 1px dashed #cbd5e1; box-sizing: border-box; }
                    .product-name { font-weight: bold; font-size: 14px; margin-bottom: 5px; height: 40px; overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; line-height: 1.4; color: #1e293b; }
                    .product-price { color: #dc2626; font-weight: bold; font-size: 16px; margin-bottom: 5px; }
                    .product-barcode { font-size: 11px; color: #64748b; font-family: monospace; }
                    .category-header { font-size: 18px; font-weight: bold; margin-top: 30px; margin-bottom: 15px; border-bottom: 2px solid #334155; padding-bottom: 5px; grid-column: 1 / -1; page-break-after: avoid; color: #0f172a; }
                    @media print {
                        .no-print { display: none !important; }
                        body { padding: 0; background: #fff; }
                        .catalog-content { padding: 0; }
                        .catalog-grid { grid-template-columns: repeat(4, 1fr); gap: 10px; }
                        .product-card { width: 100%; box-sizing: border-box; border: 1px solid #999; box-shadow: none; }
                    }
                    @media (max-width: 640px) {
                        .catalog-grid { grid-template-columns: repeat(3, 1fr); gap: 8px; }
                        .product-card { padding: 6px; }
                        .product-image, .product-no-image { height: 90px; }
                        .product-name { font-size: 12px; height: 34px; }
                        .product-price { font-size: 14px; }
                        .catalog-toolbar-title { display: none; }
                    }
                </style>
            </head>
            <body>
                <header class="catalog-toolbar no-print">
                    <button type="button" class="btn-back" onclick="goBack()">
                        ← กลับหน้าขาย POS
                    </button>
                    <span class="catalog-toolbar-title">แคตตาล็อคสินค้า</span>
                    <div class="catalog-toolbar-actions">
                        <button type="button" class="btn-print" onclick="window.print()">
                            🖨️ พิมพ์ / บันทึก PDF
                        </button>
                    </div>
                </header>
                <main class="catalog-content">
                    <h1>แคตตาล็อคสินค้า</h1>
                    <div class="catalog-grid">
        `;

        let currentGroup = null;
        products.forEach(p => {
            const group = p.group || 'ไม่มีหมวดหมู่';
            if (group !== currentGroup) {
                printHtml += `<div class="category-header">${group}</div>`;
                currentGroup = group;
            }
            const imgHtml = p.image ? `<img src="${p.image}" class="product-image">` : `<div class="product-no-image">ไม่มีรูป</div>`;
            printHtml += `
                <div class="product-card">
                    ${imgHtml}
                    <div class="product-name">${p.name}</div>
                    <div class="product-price">${Number(p.price).toFixed(2)}</div>
                    <div class="product-barcode">${p.barcode || '-'}</div>
                </div>
            `;
        });

        printHtml += `
                    </div>
                </main>
                <script>
                    function goBack() {
                        try {
                            if (window.opener && !window.opener.closed) {
                                window.close();
                                setTimeout(() => { window.location.href = 'index.html'; }, 100);
                                return;
                            }
                        } catch (_) {}
                        if (window.history.length > 1) {
                            window.history.back();
                        } else {
                            window.location.href = 'index.html';
                        }
                    }
                    window.onload = function() {
                        setTimeout(() => {
                            window.print();
                        }, 600);
                    }
                </script>
            </body>
            </html>
        `;

        const printWindow = window.open('', '_blank');
        if (printWindow) {
            printWindow.document.write(printHtml);
            printWindow.document.close();
        } else {
            // Fallback for pop-up blocker
            alert("กรุณาอนุญาต Pop-up บนเว็บบราว์เซอร์เพื่อแสดงแคตตาล็อค");
        }
    },

    // --- Category Edit Logic ---
    editProductCategory: (productId) => {
        App.checkPin(() => {
            const product = App.state.products.find(p => p.id === productId);
            if (!product) return;

            const existingGroups = [...new Set(App.state.products.map(p => p.group).filter(g => g))].sort();
            const modal = document.getElementById('price-check-modal'); // Reuse generic modal
            const overlay = document.getElementById('modal-overlay');

            modal.innerHTML = `
                <h3>แก้ไขหมวดหมู่</h3>
                <p style="color:#666; margin-bottom:15px;">สินค้า: <strong>${Utils.escapeHTML(product.name)}</strong></p>
                <div style="margin-bottom:15px;">
                    <label style="font-size:12px;">หมวดหมู่ปัจจุบัน</label>
                    <div style="font-size:18px; font-weight:bold;">${product.group || 'ไม่มีหมวดหมู่'}</div>
                </div>
                
                <label style="font-size:12px;">เลือกหมวดหมู่ใหม่ หรือ พิมพ์ใหม่</label>
                <input type="text" id="new-cat-input" list="cat-list" value="${product.group || ''}" 
                    style="width:100%; padding:10px; font-size:18px; margin-top:5px; border:1px solid #ddd; border-radius:4px;"
                    placeholder="พิมพ์ชื่อหมวดหมู่..." onfocus="this.select()"
                    onkeydown="if(event.key === 'Enter') App.saveCategory('${productId}')">
                
                <datalist id="cat-list">
                    ${existingGroups.map(g => `<option value="${g}">`).join('')}
                </datalist>

                <div style="display:flex; flex-wrap:wrap; gap:5px; margin-top:10px; max-height:150px; overflow-y:auto;">
                    ${existingGroups.map(g => `
                        <button class="filter-btn" onclick="document.getElementById('new-cat-input').value = '${g}'">${g}</button>
                    `).join('')}
                </div>

                <div style="display:flex; gap:10px; margin-top:20px;">
                    <button class="secondary-btn" style="flex:1;" onclick="App.closeModals()">ยกเลิก</button>
                    <button class="primary-btn" style="flex:1;" onclick="App.saveCategory('${productId}')">บันทึก</button>
                </div>
            `;

            overlay.classList.remove('hidden');
            modal.classList.remove('hidden');
            setTimeout(() => document.getElementById('new-cat-input').focus(), 100);
        });
    },

    saveCategory: async (productId) => {
        const newGroup = document.getElementById('new-cat-input').value.trim();
        const product = App.state.products.find(p => p.id === productId);

        if (product) {
            product.group = newGroup;
            product.updatedAt = Date.now();
            await DB.saveProductsWithCloud(App.state.products, [product.id]);
            App.closeModals();
            App.renderView('stock'); // Refresh View

            setTimeout(async () => {
                await App.alert(`เปลี่ยนหมวดหมู่เป็น "${newGroup || 'ไม่มี'}" เรียบร้อย`);
            }, 100);
        }
    },

    // --- Supplier View ---
    renderSupplierView: (container) => {
        const suppliers = DB.getSuppliers();
        container.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center;">
                <h2>ร้านส่ง / Supplier</h2>
                <button class="primary-btn" onclick="App.checkPin(() => App.openSupplierModal())">+ เพิ่มร้านค้า</button>
            </div>

            <!-- Consolidated Schedule Table -->
            <div style="margin-top:20px; background:white; padding:15px; border-radius:8px; box-shadow:var(--shadow-sm);">
                <h3 style="margin-bottom:10px; display:flex; align-items:center; gap:5px;">
                    <span class="material-symbols-rounded" style="color:var(--primary-color);">calendar_month</span> 
                    ตารางนัดลงของ (ประจำสัปดาห์/เดือน)
                </h3>
                <div style="overflow-x:auto;">
                    <table style="width:100%; min-width:500px; border-collapse:collapse; font-size:14px;">
                        <thead>
                            <tr style="background:var(--neutral-100); text-align:left; color:#666;">
                                <th style="padding:10px; border-bottom:2px solid #ddd;">วันนัดหมาย</th>
                                <th style="padding:10px; border-bottom:2px solid #ddd;">เวลา</th>
                                <th style="padding:10px; border-bottom:2px solid #ddd;">ร้านส่ง</th>
                                <th style="padding:10px; border-bottom:2px solid #ddd;">หมายเหตุ</th>
                            </tr>
                        </thead>
                        <tbody>
                            ${suppliers.filter(s => s.scheduleDay).length > 0 ?
                suppliers.filter(s => s.scheduleDay).sort((a, b) => (a.scheduleDay || '').localeCompare(b.scheduleDay || '')).map(s => `
                                    <tr style="border-bottom:1px solid #eee; cursor:pointer;" onclick="App.renderSupplierDetail('${s.id}')">
                                        <td style="padding:10px; font-weight:bold; color:var(--primary-color);">${s.scheduleDay}</td>
                                        <td style="padding:10px;">${s.scheduleTime || '-'}</td>
                                        <td style="padding:10px;">${s.name}</td>
                                        <td style="padding:10px; color:#666;">${s.scheduleNote || '-'}</td>
                                    </tr>
                                `).join('')
                : '<tr><td colspan="4" style="padding:20px; text-align:center; color:#999;">ยังไม่มีข้อมูลตารางนัดหมาย</td></tr>'}
                        </tbody>
                    </table>
                </div>
            </div>

            <h3 style="margin-top:25px; margin-bottom:10px;">รายชื่อร้านส่งทั้งหมด</h3>
            <div class="supplier-list" style="display:grid; grid-template-columns:repeat(auto-fill, minmax(300px, 1fr)); gap:20px;">
                ${suppliers.map(s => `
                    <div class="supplier-card" style="background:white; padding:20px; border-radius:var(--radius-md); box-shadow:var(--shadow-sm); cursor:pointer; position:relative;" onclick="App.renderSupplierDetail('${s.id}')">
                        <div style="display:flex; justify-content:space-between; align-items:flex-start;">
                            <div style="font-weight:bold; font-size:18px;">${s.name}</div>
                            <div style="display:flex; gap:5px;" onclick="event.stopPropagation()">
                                <button class="icon-btn" onclick="App.checkPin(() => App.openSupplierModal('${s.id}'))" style="padding:4px;" title="แก้ไขร้านส่ง"><span class="material-symbols-rounded" style="font-size:18px;">edit</span></button>
                                <button class="icon-btn dangerous" onclick="App.checkPin(() => App.deleteSupplier('${s.id}'))" style="padding:4px;" title="ลบร้านส่ง"><span class="material-symbols-rounded" style="font-size:18px;">delete</span></button>
                            </div>
                        </div>
                        <div style="color:#666; margin-top:5px;">${s.contact}</div>
                        <div style="color:var(--primary-color); margin-top:5px;">📞 ${s.phone}</div>
                        ${s.scheduleDay ? `<div style="margin-top:10px; font-size:12px; display:inline-block; padding:3px 8px; background:#e0ecff; color:var(--primary-color); border-radius:12px;">🗓️ ${s.scheduleDay} ${s.scheduleTime || ''}</div>` : ''}
                    </div>
                `).join('')}
            </div>
        `;
    },

    renderSupplierDetail: (supplierId) => {
        const suppliers = DB.getSuppliers();
        const supplier = suppliers.find(s => s.id === supplierId);
        if (!supplier) return App.renderView('suppliers');

        const prices = DB.getPricesBySupplier(supplierId);

        App.elements.viewContainer.innerHTML = `
            <button class="secondary-btn" onclick="App.renderView('suppliers')" style="margin-bottom:20px;">
                <span class="material-symbols-rounded" style="vertical-align:bottom;">arrow_back</span> กลับ
            </button>
            
            <div style="background:white; padding:20px; border-radius:8px; box-shadow:var(--shadow-sm); margin-bottom:20px;">
                <div style="display:flex; justify-content:space-between;">
                    <h2>${supplier.name}</h2>
                    <div>
                         <button class="icon-btn" onclick="App.checkPin(() => App.openSupplierModal('${supplier.id}'))"><span class="material-symbols-rounded">edit</span></button>
                         <button class="icon-btn dangerous" onclick="App.checkPin(() => App.deleteSupplier('${supplier.id}'))"><span class="material-symbols-rounded">delete</span></button>
                    </div>
                </div>
                <p>ผู้ติดต่อ: ${supplier.contact} | โทร: ${supplier.phone}</p>
                ${supplier.scheduleDay ? `
                    <div style="margin-top:15px; padding:10px; background:#f8fafe; border-left:4px solid var(--primary-color); border-radius:4px;">
                        <div style="font-weight:bold; color:var(--primary-color); margin-bottom:5px;">📅 ตารางลงของ</div>
                        <div><strong>วัน:</strong> ${supplier.scheduleDay} ${supplier.scheduleTime ? `| <strong>เวลา:</strong> ${supplier.scheduleTime}` : ''}</div>
                        ${supplier.scheduleNote ? `<div style="margin-top:5px; color:#555;"><strong>หมายเหตุ:</strong> ${supplier.scheduleNote}</div>` : ''}
                    </div>
                ` : ''}
            </div>

            <div style="display:flex; justify-content:space-between; align-items:center;">
                <h3>รายการสินค้าที่ส่ง</h3>
                <button class="primary-btn" onclick="App.openLinkProductModal('${supplier.id}')">+ เพิ่มสินค้า</button>
            </div>

            <table style="width:100%; background:white; margin-top:15px; border-radius:8px; border-collapse:collapse;">
                <thead>
                    <tr style="background:#f9f9f9; text-align:left;">
                        <th style="padding:10px;">สินค้า</th>
                        <th style="padding:10px;">ราคาขายหน้าร้าน</th>
                        <th style="padding:10px;">ต้นทุน (Cost)</th>
                        <th style="padding:10px;">กำไร/ชิ้น</th>
                        <th style="padding:10px;">ลบ</th>
                    </tr>
                </thead>
                <tbody>
                    ${prices.map(price => {
            const product = App.state.products.find(p => p.id === price.productId);
            if (!product) return '';
            const profit = product.price - price.cost;
            const profitPercent = (profit / product.price) * 100;

            let costDisplay = Utils.formatCurrency(price.cost);
            if (price.buyUnit && price.buyUnit !== 'piece') {
                let unitName = price.buyUnit === 'pack' ? 'แพ็ค' : 'ลัง';
                costDisplay = `
                                <div>${Utils.formatCurrency(price.buyPrice)} / ${unitName}</div>
                                <div style="font-size:12px; color:#666;">(ตกชิ้นละ ${Utils.formatCurrency(price.cost)})</div>
                             `;
            }

            return `
                        <tr style="border-bottom:1px solid #eee;">
                            <td style="padding:10px;">${Utils.escapeHTML(product.name)}</td>
                            <td style="padding:10px;">${Utils.formatCurrency(product.price)}</td>
                            <td style="padding:10px; font-weight:bold;">${costDisplay}</td>
                            <td style="padding:10px; color:${profit > 0 ? 'green' : 'red'};">
                                ${Utils.formatCurrency(profit)} (${profitPercent.toFixed(1)}%)
                            </td>
                            <td style="padding:10px;">
                                <button class="icon-btn dangerous" onclick="DB.deleteSupplierPrice('${supplier.id}', '${product.id}'); App.renderSupplierDetail('${supplier.id}');">
                                    <span class="material-symbols-rounded">close</span>
                                </button>
                            </td>
                        </tr>
                        `;
        }).join('')}
                </tbody>
            </table>
        `;
    },

    // --- Image Adjuster & Cropper (Rotate 90°, Smooth Touch Pinch & Pan) ---
    showImageAdjusterModal: (rawImageBase64, onSave) => {
        if (!rawImageBase64) return;
        const existing = document.getElementById('image-adjuster-overlay');
        if (existing) existing.remove();

        const overlay = document.createElement('div');
        overlay.id = 'image-adjuster-overlay';
        overlay.className = 'image-adjuster-overlay';
        overlay.innerHTML = `
            <div class="image-adjuster-panel">
                <div class="image-adjuster-header">
                    <h3><span class="material-symbols-rounded" style="color:#38bdf8;">crop_rotate</span> จัดตำแหน่งภาพสินค้า</h3>
                    <button type="button" class="icon-btn" onclick="document.getElementById('image-adjuster-overlay').remove()">
                        <span class="material-symbols-rounded">close</span>
                    </button>
                </div>
                
                <div class="image-crop-stage" id="image-crop-stage">
                    <canvas id="image-crop-canvas" width="280" height="280"></canvas>
                    <div class="image-crop-grid"></div>
                </div>

                <div class="image-adjuster-minimal-tools">
                    <button type="button" class="image-tool-btn" id="btn-crop-rotate">
                        <span class="material-symbols-rounded">rotate_right</span> หมุน 90°
                    </button>
                    <button type="button" class="image-tool-btn" id="btn-crop-reset" style="background:#1e293b;">
                        <span class="material-symbols-rounded">restart_alt</span> รีเซ็ต
                    </button>
                </div>

                <div style="font-size:12px; color:#94a3b8; text-align:center; margin:8px 0 14px 0;">
                    👆 <b>1 นิ้ว:</b> ลากเลื่อน • ✌️ <b>2 นิ้ว:</b> กาง/หุบเพื่อซูม
                </div>

                <div class="image-adjuster-actions">
                    <button type="button" class="secondary-btn" style="flex:1;" onclick="document.getElementById('image-adjuster-overlay').remove()">ยกเลิก</button>
                    <button type="button" class="primary-btn" id="btn-crop-apply" style="flex:2;">ตกลง (ใช้รูปนี้)</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const canvas = document.getElementById('image-crop-canvas');
        const ctx = canvas.getContext('2d');
        const stage = document.getElementById('image-crop-stage');

        const img = new Image();
        let rotation = 0; // 0, 90, 180, 270
        let scale = 1.0;
        let baseScale = 1.0;
        let offsetX = 0;
        let offsetY = 0;

        const draw = () => {
            if (!img.complete || img.naturalWidth === 0) return;
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.save();
            ctx.translate(canvas.width / 2 + offsetX, canvas.height / 2 + offsetY);
            ctx.rotate((rotation * Math.PI) / 180);
            ctx.scale(baseScale * scale, baseScale * scale);
            ctx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2, img.naturalWidth, img.naturalHeight);
            ctx.restore();
        };

        img.onload = () => {
            const maxDim = Math.max(img.naturalWidth, img.naturalHeight);
            baseScale = 280 / (maxDim || 280);
            draw();
        };
        img.src = rawImageBase64;

        // Rotation & Reset
        document.getElementById('btn-crop-rotate').onclick = () => {
            rotation = (rotation + 90) % 360;
            draw();
        };
        document.getElementById('btn-crop-reset').onclick = () => {
            rotation = 0;
            scale = 1.0;
            offsetX = 0;
            offsetY = 0;
            draw();
        };

        // Smooth Multi-Touch Handling (1-finger Pan & 2-finger Pinch Zoom)
        let touchMode = 'none'; // 'pan' | 'pinch'
        let startPinchDist = 0;
        let initialPinchScale = 1.0;
        let lastTouchX = 0;
        let lastTouchY = 0;
        let lastTapTime = 0;

        stage.addEventListener('touchstart', (e) => {
            e.preventDefault();
            if (e.touches.length === 1) {
                touchMode = 'pan';
                lastTouchX = e.touches[0].clientX;
                lastTouchY = e.touches[0].clientY;
            } else if (e.touches.length >= 2) {
                touchMode = 'pinch';
                const t1 = e.touches[0];
                const t2 = e.touches[1];
                startPinchDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
                initialPinchScale = scale;
                lastTouchX = (t1.clientX + t2.clientX) / 2;
                lastTouchY = (t1.clientY + t2.clientY) / 2;
            }
        }, { passive: false });

        stage.addEventListener('touchmove', (e) => {
            e.preventDefault();
            if (touchMode === 'pan' && e.touches.length === 1) {
                const t = e.touches[0];
                offsetX += (t.clientX - lastTouchX);
                offsetY += (t.clientY - lastTouchY);
                lastTouchX = t.clientX;
                lastTouchY = t.clientY;
                draw();
            } else if (e.touches.length >= 2) {
                const t1 = e.touches[0];
                const t2 = e.touches[1];
                const currentDist = Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
                if (startPinchDist > 0) {
                    const factor = currentDist / startPinchDist;
                    scale = Math.min(5.0, Math.max(0.3, initialPinchScale * factor));
                }
                const midX = (t1.clientX + t2.clientX) / 2;
                const midY = (t1.clientY + t2.clientY) / 2;
                offsetX += (midX - lastTouchX);
                offsetY += (midY - lastTouchY);
                lastTouchX = midX;
                lastTouchY = midY;
                draw();
            }
        }, { passive: false });

        stage.addEventListener('touchend', (e) => {
            const now = Date.now();
            if (e.touches.length === 1) {
                touchMode = 'pan';
                lastTouchX = e.touches[0].clientX;
                lastTouchY = e.touches[0].clientY;
            } else if (e.touches.length === 0) {
                if (now - lastTapTime < 300) {
                    // Double tap: toggle zoom
                    if (scale > 1.2) {
                        scale = 1.0;
                        offsetX = 0;
                        offsetY = 0;
                    } else {
                        scale = 1.8;
                    }
                    draw();
                }
                lastTapTime = now;
                touchMode = 'none';
            }
        });

        // Mouse Drag & Wheel Support
        let isMouseDown = false;
        let mouseStartX = 0;
        let mouseStartY = 0;

        stage.addEventListener('mousedown', (e) => {
            isMouseDown = true;
            mouseStartX = e.clientX - offsetX;
            mouseStartY = e.clientY - offsetY;
        });
        window.addEventListener('mousemove', (e) => {
            if (!isMouseDown) return;
            offsetX = e.clientX - mouseStartX;
            offsetY = e.clientY - mouseStartY;
            draw();
        });
        window.addEventListener('mouseup', () => {
            isMouseDown = false;
        });
        stage.addEventListener('wheel', (e) => {
            e.preventDefault();
            const zoomFactor = e.deltaY < 0 ? 1.08 : 0.92;
            scale = Math.min(5.0, Math.max(0.3, scale * zoomFactor));
            draw();
        }, { passive: false });

        // Apply & Export
        document.getElementById('btn-crop-apply').onclick = () => {
            const outCanvas = document.createElement('canvas');
            outCanvas.width = 300;
            outCanvas.height = 300;
            const outCtx = outCanvas.getContext('2d');
            
            outCtx.fillStyle = '#ffffff';
            outCtx.fillRect(0, 0, 300, 300);

            outCtx.save();
            const exportScale = 300 / 280;
            outCtx.translate(150 + offsetX * exportScale, 150 + offsetY * exportScale);
            outCtx.rotate((rotation * Math.PI) / 180);
            outCtx.scale(baseScale * scale * exportScale, baseScale * scale * exportScale);
            outCtx.drawImage(img, -img.naturalWidth / 2, -img.naturalHeight / 2, img.naturalWidth, img.naturalHeight);
            outCtx.restore();

            const finalBase64 = outCanvas.toDataURL('image/jpeg', 0.75);
            overlay.remove();
            if (typeof onSave === 'function') onSave(finalBase64);
        };
    },

    // --- Modals (Product, Supplier, Security) ---
    openProductModal: (editId = null) => {
        App.closeModals(); // Prevent Overlap
        const product = editId ? App.state.products.find(p => p.id === editId) : null;
        const modal = document.getElementById('product-modal');
        const overlay = document.getElementById('modal-overlay');

        // Initial Groups for Autocomplete
        const existingGroups = [...new Set(App.state.products.map(p => p.group).filter(g => g))];

        // Supplier Prices for Comparison
        const supplierPrices = product ? DB.getPricesByProduct(product.id) : [];
        supplierPrices.sort((a, b) => a.cost - b.cost); // Best price first
        const suppliers = DB.getSuppliers();

        modal.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center;">
                <h2 style="margin:0;">${product ? 'แก้ไขสินค้า' : 'เพิ่มสินค้าใหม่'}</h2>
                <button type="button" onclick="App.closeModals()" style="background:transparent; border:none; cursor:pointer; color:#888; padding:5px; margin-right:-5px;">
                    <span class="material-symbols-rounded" style="font-size:28px;">close</span>
                </button>
            </div>
            <form id="product-form" style="display:flex; flex-direction:column; gap:10px; margin-top:15px;">
                <input type="hidden" id="p-id" value="${product ? product.id : ''}">
                
                <div style="display:flex; flex-wrap:wrap; gap:12px;">
                    <div style="flex: 1 1 240px;">
                        <label style="font-weight:bold;">บาร์โค้ดสินค้า (ขวด / ชิ้น)</label>
                        <div style="display:flex; gap:5px;">
                            <input type="text" id="p-barcode" value="${product && product.hasBarcode !== false ? product.barcode : ''}" placeholder="สแกนบาร์โค้ดขวด/ชิ้น" style="flex:1;" onkeydown="if(event.key==='Enter'){ event.preventDefault(); }">
                            <button type="button" class="secondary-btn" onclick="App.scanIntoInput('p-barcode')">Scan</button>
                        </div>
                        <small style="color:#667085;">ใช้ยิงขายปลีกทีละขวด/ชิ้น (ปล่อยว่างได้)</small>
                    </div>
                    <div style="flex: 1 1 240px;">
                        <label style="font-weight:bold; color:#0d47a1;">📦 บาร์โค้ดลัง / แพ็ค (ถ้ามี)</label>
                        <div style="display:flex; gap:5px;">
                            <input type="text" id="p-pack-barcode" value="${product ? (product.packBarcode || '') : ''}" placeholder="สแกนบาร์โค้ดข้างลังที่นี่" style="flex:1; border-color:#90caf9;" onkeydown="if(event.key==='Enter'){ event.preventDefault(); }">
                            <button type="button" class="secondary-btn" onclick="App.scanIntoInput('p-pack-barcode')">Scan</button>
                        </div>
                        <small style="color:#1565c0;">ยิงขายยกลัง หรือยิงหาสินค้าเพื่อรับสต็อก</small>
                    </div>
                </div>

                <div style="display:flex; flex-wrap:wrap; gap:12px; background:#f5faff; border:1px solid #b8daff; border-radius:8px; padding:10px;">
                    <div style="flex: 1 1 140px;">
                        <label style="font-size:13px; font-weight:bold; color:#0d47a1;">1 ลัง/แพ็ค มีกี่ขวด/ชิ้น</label>
                        <input type="number" id="p-wholesale-qty" value="${product ? (product.wholesaleQty || '') : ''}" placeholder="เช่น 12" style="width:100%;" oninput="const sc=document.getElementById('sc-per-pack'); if(sc){ sc.value=this.value; App.calcStockPreview(); }">
                    </div>
                    <div style="flex: 1 1 160px;">
                        <label style="font-size:13px; font-weight:bold; color:#0d47a1;">ราคาขายยกลัง/แพ็ค (บาท)</label>
                        <input type="number" step="0.5" id="p-wholesale-price" value="${product ? (product.wholesalePrice || '') : ''}" placeholder="ใส่ถ้ามีราคาเหมาลัง" style="width:100%;">
                    </div>
                    <div style="flex: 1 1 180px;">
                        <label style="font-size:13px; font-weight:bold; color:#333;">หมวดหมู่</label>
                        <input type="text" id="p-group" list="group-list" value="${product && product.group ? product.group : ''}"
                            placeholder="เช่น สุรา/เบียร์, น้ำอัดลม" style="width:100%;">
                        <datalist id="group-list">
                            ${existingGroups.map(g => `<option value="${g}">`).join('')}
                        </datalist>
                        <div id="p-group-suggestions" class="category-suggestions"></div>
                    </div>
                </div>

                <label>ชื่อสินค้า (ระบุรสชาติ/ขนาด)</label>
                <input type="text" id="p-name" value="${product ? product.name : ''}" required placeholder="เช่น โค้ก (กระป๋อง), เบอร์ 0 (10 ฟอง)" style="width:100%;">
                
                <div style="display:flex; flex-wrap:wrap; gap:12px;">
                    <div style="flex: 1 1 140px;">
                        <label>ราคาขาย (บาท)</label>
                        <input type="number" step="0.5" id="p-price" value="${product ? product.price : ''}" required style="width:100%;">
                    </div>
                    <div style="flex: 1 1 110px;">
                        <label>หน่วยนับ</label>
                        <select id="p-unit-label" style="width:100%; padding:9px; border:1px solid #ccc; border-radius:6px; font-size:15px;">
                            ${['ชิ้น', 'ขวด', 'ซอง', 'กระป๋อง', 'กล่อง', 'แพ็ค', 'ฟอง', 'แก้ว', 'ถุง', 'อัน', 'โหล', 'หวี'].map(u => `<option value="${u}" ${((product?.unitLabel || 'ชิ้น') === u) ? 'selected' : ''}>${u}</option>`).join('')}
                        </select>
                    </div>
                    <div style="flex: 1 1 130px;">
                        <label>ต้นทุน (Cost)</label>
                        <input type="number" step="0.5" id="p-cost" value="${product ? (product.cost || '') : ''}" placeholder="ใส่เพื่อคิดกำไร" style="width:100%;">
                    </div>
                    <div style="flex: 1 1 130px;">
                        <label>ราคาเป๋าตัง (60:40)</label>
                        <input type="number" step="0.5" id="p-tct-price" value="${product ? (product.thaiChuaiThaiPrice || '') : ''}" placeholder="ระบุราคาที่นี่" style="width:100%;">
                    </div>
                </div>

                 <div style="display:flex; flex-wrap:wrap; gap:15px; align-items:flex-start; margin-top:10px;">
                    <!-- Stock Column -->
                    <div style="flex: 1 1 250px;">
                         <!-- Stock / Bundle Switch -->
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:5px;">
                            <label style="margin:0; font-weight:bold;">จำนวนสต็อกคงเหลือ</label>
                            <label style="font-size:12px; display:flex; align-items:center; gap:3px; cursor:pointer;">
                                <input type="checkbox" id="p-is-bundle" ${product && product.parentId ? 'checked' : ''} onchange="App.toggleBundleMode()">
                                ตัดสต็อกสินค้าอื่น
                            </label>
                        </div>

                        <!-- Normal Stock Input -->
                        <div id="stock-input-group">
                            <div style="display:flex; gap:5px;">
                                <input type="number" id="p-stock" value="${product ? product.stock : ''}" style="flex:1;" placeholder="จำนวนชิ้นทั้งหมด">
                                <button type="button" class="secondary-btn" onclick="Utils.toggle('stock-calc-panel')">
                                    <span class="material-symbols-rounded">calculate</span>
                                </button>
                            </div>
                             <!-- Inline Stock Calculator -->
                             <div id="stock-calc-panel" class="hidden" style="background:var(--neutral-100); padding:10px; margin-top:5px; border-radius:8px; border:1px solid var(--neutral-300);">
                                <div style="font-size:12px; color:#666; margin-bottom:5px;">รับของเข้าเป็นลัง (คำนวณเป็นจำนวนขวด/ชิ้นอัตโนมัติ)</div>
                                <div style="display:flex; gap:5px; align-items:center;">
                                    <input type="number" id="sc-packs" placeholder="จำนวนลัง" style="flex:1; padding:5px; text-align:center;" oninput="App.calcStockPreview()">
                                    <span>x</span>
                                    <input type="number" id="sc-per-pack" value="${product ? (product.wholesaleQty || '') : ''}" placeholder="ชิ้น/ลัง" style="flex:1; padding:5px; text-align:center;" oninput="App.calcStockPreview()">
                                    <span>=</span>
                                    <div id="sc-total" style="font-weight:bold; color:var(--primary-color); width:50px; text-align:right;">0</div>
                                </div>
                                <div style="display:flex; gap:5px; margin-top:5px;">
                                    <button type="button" class="primary-btn small" style="flex:1;" onclick="App.applyStockCalc(true)">+เพิ่มเข้าสต็อก</button>
                                    <button type="button" class="secondary-btn small" style="flex:1;" onclick="App.applyStockCalc(false)">แทนที่สต็อก</button>
                                </div>
                            </div>
                        </div>

                        <!-- Bundle Config Group -->
                        <div id="bundle-input-group" class="hidden" style="background:#fff3cd; padding:10px; border-radius:8px; border:1px solid #ffeeba;">
                            <label style="font-size:12px; display:block; margin-bottom:3px;">สินค้าหลัก (Parent)</label>
                            <input type="text" id="p-parent-search" placeholder="ค้นหา/ยิงบาร์โค้ด" style="width:100%; padding:5px; margin-bottom:5px;" oninput="App.searchParent(this.value)">
                            <select id="p-parent-id" style="width:100%; padding:5px; margin-bottom:5px;">
                                ${product && product.parentId ? (() => {
                const parent = App.state.products.find(p => p.id === product.parentId);
                return parent ? `<option value="${parent.id}">${parent.name}</option>` : '<option value="">เลือกสินค้าหลัก...</option>';
            })() : '<option value="">เลือกสินค้าหลัก...</option>'}
                            </select>
                            <label style="font-size:12px; display:block; margin-bottom:3px;">จำนวนที่ตัด (Pack Size)</label>
                            <div style="display:flex; align-items:center; gap:5px;">
                                <input type="number" id="p-pack-size" value="${product ? product.packSize || 1 : 12}" style="width:100%; padding:5px; text-align:center;">
                                <span style="font-size:12px; color:#666;">ชิ้น</span>
                            </div>
                        </div>

                        <!-- Location Field (New) -->
                        <div style="margin-top:10px;">
                            <label>จุดวางสินค้า (Location)</label>
                            <input type="text" id="p-location" value="${product ? (product.location || '') : ''}" placeholder="เช่น ชั้น 2, ล็อค A, หลังตู้เย็น" style="width:100%; padding:8px; border:1px solid #ddd; border-radius:4px; font-size:16px;">
                        </div>
                        <div style="margin-top:10px;">
                            <label>วันที่ลงสต็อค (Entry Date)</label>
                            <input type="date" id="p-entry-date" value="${product ? (product.entryDate || '') : new Date().toISOString().split('T')[0]}" style="width:100%; padding:8px; border:1px solid #ddd; border-radius:4px; font-size:16px;">
                        </div>
                    </div>
                
                    <!-- Tags & Image Column -->
                    <div style="flex: 1 1 200px; display:flex; flex-direction:column; gap:10px;">
                        <div>
                            <label>วันหมดอายุ (Expiry)</label>
                            <input type="date" id="p-expiry" value="${product ? (product.expiryDate || '') : ''}" style="width:100%; margin-bottom:10px;">
                        </div>
                        
                        <div>
                            <label>ป้ายกำกับ (Tags)</label>
                            <div style="display:flex; gap:5px; flex-wrap:wrap;">
                                <label class="tag-check" style="cursor:pointer; padding:5px 8px; border:1px solid #ddd; border-radius:15px; display:flex; align-items:center; gap:3px;">
                                    <input type="checkbox" name="p-tags" value="promo" ${product && product.tags && product.tags.includes('promo') ? 'checked' : ''}>
                                    🔥 โปรฯ
                                </label>
                                <label class="tag-check" style="cursor:pointer; padding:5px 8px; border:1px solid #ddd; border-radius:15px; display:flex; align-items:center; gap:3px;">
                                    <input type="checkbox" name="p-tags" value="expiry" ${product && product.tags && product.tags.includes('expiry') ? 'checked' : ''}>
                                    ⏳ ใกล้หมด
                                </label>
                                 <label class="tag-check" style="cursor:pointer; padding:5px 8px; border:1px solid #ddd; border-radius:15px; display:flex; align-items:center; gap:3px;">
                                    <input type="checkbox" name="p-tags" value="new" ${product && product.tags && product.tags.includes('new') ? 'checked' : ''}>
                                    ✨ ใหม่
                                </label>
                            </div>
                        </div>

                        <div style="margin-top:15px;">
                            <label style="font-weight:bold; color:var(--primary-color);">รูปภาพสินค้า</label>
                            <div style="display:flex; gap:10px; align-items:center; margin-top:5px;">
                                <div id="p-image-preview" data-base64="${product && product.image ? product.image : ''}" style="width:80px; height:80px; background:#f0f7ff; border-radius:12px; overflow:hidden; flex-shrink:0; border:2px dashed var(--primary-color); display:flex; align-items:center; justify-content:center; cursor:pointer;" title="แตะเพื่อหมุน/ซูม/ปรับแต่งรูปภาพ">
                                    ${product && product.image ? `<img src="${product.image}" style="width:100%;height:100%;object-fit:cover;">` : '<span class="material-symbols-rounded" style="font-size:32px; color:var(--primary-color); opacity:0.5;">add_a_photo</span>'}
                                </div>
                                <div style="flex:1; display:flex; flex-direction:column; gap:6px;">
                                    <input type="file" id="p-image-camera" accept="image/*" capture="environment" style="display:none;">
                                    <input type="file" id="p-image-file" accept="image/*" style="display:none;">
                                    
                                    <div style="display:flex; gap:6px;">
                                        <button type="button" class="primary-btn" onclick="document.getElementById('p-image-camera').click()" style="flex:1; display:flex; align-items:center; justify-content:center; gap:4px; height:38px; font-size:13px; padding:0 8px;">
                                            <span class="material-symbols-rounded" style="font-size:18px;">photo_camera</span> ถ่ายรูป
                                        </button>
                                        <button type="button" class="secondary-btn" onclick="document.getElementById('p-image-file').click()" style="flex:1; display:flex; align-items:center; justify-content:center; gap:4px; height:38px; font-size:13px; padding:0 8px; background:white; border:1px solid #cbd5e1; color:#334155;">
                                            <span class="material-symbols-rounded" style="font-size:18px;">image</span> เลือกรูป
                                        </button>
                                    </div>
                                    <div style="font-size:11px; color:#888;">* แตะที่รูปเพื่อหมุน/ซูมปรับตำแหน่งได้</div>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>



                <!-- Supplier Comparison -->
                ${supplierPrices.length > 0 ? `
                    <div style="margin-top:15px; border-top:1px solid #eee; padding-top:15px;">
                        <div style="font-size:12px; font-weight:bold; color:#666; margin-bottom:5px;">เปรียบเทียบราคาร้านส่ง</div>
                        <table style="width:100%; border-collapse:collapse; font-size:12px;">
                            <thead style="background:#f9f9f9;">
                                <tr style="color:#666;">
                                    <th style="padding:5px; text-align:left;">ร้านค้า</th>
                                    <th style="padding:5px; text-align:right;">ทุน/ชิ้น</th>
                                    <th style="padding:5px; text-align:right;">หน่วยซื้อ</th>
                                </tr>
                            </thead>
                            <tbody>
                                ${supplierPrices.map((p, i) => {
                const s = suppliers.find(x => x.id === p.supplierId);
                return `
                                        <tr style="border-bottom:1px solid #eee; ${i === 0 ? 'background:#ecfdf5;' : ''}">
                                            <td style="padding:5px;">${s ? s.name : '-'} ${i === 0 ? '⭐' : ''}</td>
                                            <td style="padding:5px; text-align:right; font-weight:bold; color:${i === 0 ? 'var(--success-color)' : 'inherit'};">
                                                ${Utils.formatCurrency(p.cost)}
                                            </td>
                                            <td style="padding:5px; text-align:right; color:#666;">
                                                ${p.buyUnit === 'piece' ? 'ชิ้น' : (p.buyUnit === 'pack' ? 'แพ็ค' : 'ลัง') + ` (${p.packSize})`}
                                            </td>
                                        </tr>
                                    `;
            }).join('')}
                            </tbody>
                        </table>
                    </div>
                ` : ''}

                <div style="display:flex; gap:10px; margin-top:15px;">
                    <button type="button" class="secondary-btn" style="flex:1;" onclick="App.closeModals()">ยกเลิก</button>
                    <button type="submit" class="primary-btn" style="flex:1;">บันทึก</button>
                </div>
            </form>
        `;

        setTimeout(() => {
            const camInput = document.getElementById('p-image-camera');
            const fileInput = document.getElementById('p-image-file');
            const preview = document.getElementById('p-image-preview');

            const handleImageAdjust = (base64) => {
                App.showImageAdjusterModal(base64, (cropped) => {
                    preview.innerHTML = `<img src="${cropped}" style="width:100%;height:100%;object-fit:cover;">`;
                    preview.dataset.base64 = cropped;
                });
            };

            preview.onclick = () => {
                if (preview.dataset.base64) {
                    handleImageAdjust(preview.dataset.base64);
                } else if (camInput) {
                    camInput.click();
                }
            };

            // Toggle Visuals for Tags
            document.querySelectorAll('input[name="p-tags"]').forEach(chk => {
                chk.addEventListener('change', (e) => {
                    e.target.parentElement.style.background = e.target.checked ? '#e0ecff' : 'transparent';
                    e.target.parentElement.style.borderColor = e.target.checked ? 'var(--primary-color)' : '#ddd';
                });
                if (chk.checked) {
                    chk.parentElement.style.background = '#e0ecff';
                    chk.parentElement.style.borderColor = 'var(--primary-color)';
                }
            });

            const onFileSelected = async (e) => {
                if (e.target.files && e.target.files[0]) {
                    try {
                        const originalBase64 = await Utils.fileToBase64(e.target.files[0]);
                        handleImageAdjust(originalBase64);
                    } catch (err) {
                        console.error('File Upload Error:', err);
                        App.alert('ไม่สามารถอัปโหลดรูปภาพนี้ได้');
                    }
                    e.target.value = ''; // Reset for re-selection
                }
            };

            if (camInput) camInput.addEventListener('change', onFileSelected);
            if (fileInput) fileInput.addEventListener('change', onFileSelected);
            document.getElementById('product-form').addEventListener('submit', async (e) => {
                e.preventDefault();
                let id = document.getElementById('p-id').value || Utils.generateId();
                const enteredBarcode = document.getElementById('p-barcode').value.trim();
                const barcodeIdentity = Utils.resolveProductBarcode(
                    enteredBarcode,
                    id,
                    product && product.hasBarcode === false ? (product.internalCode || product.barcode) : ''
                );
                const { barcode, hasBarcode, internalCode } = barcodeIdentity;
                const group = document.getElementById('p-group').value.trim();
                const name = document.getElementById('p-name').value;
                const price = parseFloat(document.getElementById('p-price').value);
                let stock = parseInt(document.getElementById('p-stock').value) || 0;

                // New Fields
                const cost = parseFloat(document.getElementById('p-cost').value) || 0;
                const thaiChuaiThaiPrice = parseFloat(document.getElementById('p-tct-price').value) || 0;
                const location = document.getElementById('p-location').value.trim(); // Get Location
                const entryDate = document.getElementById('p-entry-date').value; // Get Entry Date
                const expiryDate = document.getElementById('p-expiry').value;
                const tags = Array.from(document.querySelectorAll('input[name="p-tags"]:checked')).map(cb => cb.value);

                // --- Duplicate Barcode Check (checks both piece barcode & pack/carton barcode) ---
                const packBarcodeCheckVal = (document.getElementById('p-pack-barcode')?.value || '').trim();
                let dupCode = '';
                let existingProduct = null;
                if (hasBarcode) {
                    existingProduct = App.findDuplicateBarcodeProduct(barcode, id);
                    if (existingProduct) dupCode = barcode;
                }
                if (!existingProduct && packBarcodeCheckVal) {
                    existingProduct = App.findDuplicateBarcodeProduct(packBarcodeCheckVal, id);
                    if (existingProduct) dupCode = packBarcodeCheckVal;
                }

                if (existingProduct) {
                    const isQuick = existingProduct.name.startsWith('(ขายด่วน)');
                    if (isQuick && dupCode === barcode) {
                        if (!await App.confirm(`ตรวจสอบพบ "ประวัติการขายด่วน" ที่รอดำเนินการ\n(คุณเคยขายติดลบไป ${existingProduct.stock} ชิ้น)\n\nระบบจะทำการอัปเดตข้อมูล และนำปริมาณที่กรอกมาหักลบยอดค้างให้โดยอัตโนมัติ (หักลบแล้วเหลือ ${stock + existingProduct.stock} ชิ้น)\n\nคุณต้องการแก้ไขและหักลบสต็อกอัตโนมัติหรือไม่?`)) {
                            return;
                        }

                        // Proceed to adopt the debt and OVERWRITE the quick product
                        id = existingProduct.id; // Override the new ID to use the quick product's ID
                        stock = stock + existingProduct.stock; // Math: e.g. 20 + (-5) = 15
                        // Let it continue to save!
                    } else {
                        App.showDuplicateBarcodePopup(existingProduct, dupCode, stock);
                        return; // STOP SAVE
                    }
                }
                // -------------------------------

                const existingImage = product ? product.image : null;
                const newImage = preview.dataset.base64 || existingImage;

                // Bundle Logic
                const isBundle = document.getElementById('p-is-bundle').checked;
                let parentId = null;
                let packSize = null;
                if (isBundle) {
                    parentId = document.getElementById('p-parent-id').value;
                    packSize = parseInt(document.getElementById('p-pack-size').value) || 1;
                }

                // Wholesale Logic
                const wholesaleQty = parseInt(document.getElementById('p-wholesale-qty').value) || 0;
                const wholesalePrice = parseFloat(document.getElementById('p-wholesale-price').value) || 0;
                const packBarcode = document.getElementById('p-pack-barcode').value.trim(); // Get Pack Barcode

                const unitLabel = document.getElementById('p-unit-label')?.value || (product ? (product.unitLabel || 'ชิ้น') : 'ชิ้น');
                const unitsPerBox = wholesaleQty > 0 ? wholesaleQty : (product ? (product.unitsPerBox || 0) : 0);

                const newProduct = {
                    id, barcode, group, name, price, stock, image: newImage,
                    cost, thaiChuaiThaiPrice, expiryDate, tags, location, entryDate, // Save Location & Entry Date
                    parentId, packSize, wholesaleQty, wholesalePrice, packBarcode,
                    unitsPerBox,
                    unitLabel,
                    hasBarcode,
                    internalCode,
                    updatedAt: Date.now() // Auto-Timestamp
                };

                DB.saveProduct(newProduct);
                App.closeModals();
                App.renderView('stock');
            });
        }, 100);

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
        App.setupCategorySuggestions('p-group', 'p-group-suggestions');
    },

    // --- Quick Receive Carton Stock (when scanning packBarcode in Stock view) ---
    promptReceivePackStock: (product) => {
        if (!product) return;
        document.getElementById('receive-pack-overlay')?.remove();
        const perPack = Number(product.wholesaleQty || product.unitsPerBox) || 1;
        const unit = Utils.escapeHTML(product.unitLabel || 'ชิ้น');
        const currentStock = Number(product.stock) || 0;

        const overlay = document.createElement('div');
        overlay.id = 'receive-pack-overlay';
        overlay.style.cssText = 'position:fixed; inset:0; background:rgba(0,0,0,0.6); z-index:2147483200; display:flex; align-items:center; justify-content:center; padding:16px;';
        overlay.innerHTML = `
            <div style="background:#fff; width:100%; max-width:380px; border-radius:16px; padding:20px; box-shadow:0 10px 30px rgba(0,0,0,0.3); text-align:center;">
                <div style="font-size:38px; margin-bottom:4px;">📦</div>
                <h3 style="margin:0 0 6px; font-size:19px; color:#0f172a;">รับสต็อกเข้าเป็นลัง</h3>
                <div style="font-weight:700; font-size:16px; color:#1565c0; margin-bottom:6px;">${Utils.escapeHTML(product.name)}</div>
                <div style="font-size:13px; color:#475569; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; padding:8px; margin-bottom:14px;">
                    1 ลัง = <strong>${perPack} ${unit}</strong> · คงเหลือเดิม: <strong>${currentStock} ${unit}</strong>
                </div>
                <label style="display:block; font-size:14px; font-weight:700; color:#334155; margin-bottom:6px;">จำนวนลังที่รับเข้า</label>
                <input type="number" id="recv-pack-qty" value="1" min="1" inputmode="numeric" style="width:100%; padding:12px; font-size:24px; font-weight:800; text-align:center; border:2px solid #2563eb; border-radius:10px; margin-bottom:8px;">
                <div id="recv-pack-preview" style="font-size:14px; font-weight:700; color:#15803d; margin-bottom:16px;">
                    +${perPack} ${unit} ➔ รวมเป็น ${currentStock + perPack} ${unit}
                </div>
                <div style="display:flex; flex-direction:column; gap:8px;">
                    <button type="button" id="btn-recv-pack-confirm" class="primary-btn" style="padding:12px; font-size:16px; font-weight:700;">✅ บันทึกรับเข้าสต็อก</button>
                    <button type="button" id="btn-recv-pack-edit" class="secondary-btn" style="padding:10px; font-size:14px;">✏️ แก้ไขข้อมูลสินค้านี้</button>
                    <button type="button" id="btn-recv-pack-cancel" class="secondary-btn" style="background:#fff; border:1px solid #cbd5e1; color:#475569; padding:10px;">ยกเลิก</button>
                </div>
            </div>
        `;
        document.body.appendChild(overlay);

        const inp = overlay.querySelector('#recv-pack-qty');
        const preview = overlay.querySelector('#recv-pack-preview');
        const updatePreview = () => {
            const packs = Math.max(0, parseInt(inp.value, 10) || 0);
            const addUnits = packs * perPack;
            preview.textContent = `+${addUnits} ${unit} ➔ รวมเป็น ${currentStock + addUnits} ${unit}`;
        };
        inp.addEventListener('input', updatePreview);
        setTimeout(() => { inp.focus(); inp.select(); }, 50);

        const doSave = async () => {
            const packs = parseInt(inp.value, 10) || 0;
            if (packs <= 0) return;
            const addUnits = packs * perPack;
            product.stock = currentStock + addUnits;
            product.updatedAt = Date.now();
            DB.saveProduct(product);
            overlay.remove();
            App.renderView('stock');
            await App.alert(`✅ รับเข้าสต็อกเรียบร้อย!\n${product.name}\nรับเพิ่ม ${packs} ลัง (+${addUnits} ${unit})\nคงเหลือทั้งหมด ${product.stock} ${unit}`);
        };

        overlay.querySelector('#btn-recv-pack-confirm').onclick = doSave;
        inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(); } });
        overlay.querySelector('#btn-recv-pack-edit').onclick = () => { overlay.remove(); App.openProductModal(product.id); };
        overlay.querySelector('#btn-recv-pack-cancel').onclick = () => overlay.remove();
    },

    // --- Duplicate Check & Input Scan Helpers ---
    scanIntoInput: (inputId) => {
        App._scanTargetInputId = inputId;
        if (App.state && App.state.cameraScanner) {
            App.state.cameraScanner.lastCode = null;
            App.state.cameraScanner.lastAt = 0;
        }
        App.openCameraScanner();
    },

    findDuplicateBarcodeProduct: (code, excludeId = '') => {
        const clean = String(code || '').trim();
        if (!clean) return null;
        return App.state.products.find(p =>
            String(p.id) !== String(excludeId) && (
                (p.hasBarcode !== false && p.barcode === clean) ||
                (p.packBarcode && p.packBarcode === clean)
            )
        ) || null;
    },

    showDuplicateBarcodePopup: (existingProduct, dupCode = '', stockToAdd = 0) => {
        document.getElementById('dup-warning-overlay')?.remove();
        const warningHtml = `
            <div id="dup-warning-overlay" style="position:fixed; inset:0; background:rgba(0,0,0,0.55); z-index:20000; display:flex; align-items:center; justify-content:center; padding:16px;">
                <div style="background:white; padding:20px; border-radius:14px; width:100%; max-width:400px; text-align:center; box-shadow:0 8px 30px rgba(0,0,0,0.3);">
                    <div style="font-size:44px; margin-bottom:6px;">⚠️</div>
                    <h3 style="margin:0 0 8px;">บาร์โค้ดนี้มีอยู่แล้ว!</h3>
                    ${dupCode ? `<div style="font-family:monospace; font-size:13px; color:#b91c1c; background:#fef2f2; padding:4px 10px; border-radius:6px; display:inline-block; margin-bottom:10px;">${Utils.escapeHTML(dupCode)}</div>` : ''}
                    <div style="background:#f8fafc; border:1px solid #e2e8f0; padding:12px; border-radius:8px; margin-bottom:14px; text-align:left; font-size:14px; line-height:1.6;">
                        <div><strong>สินค้า:</strong> ${Utils.escapeHTML(existingProduct.name)}</div>
                        <div><strong>ราคาขาย:</strong> ${Utils.formatCurrency(existingProduct.price)}</div>
                        <div><strong>สต็อกคงเหลือ:</strong> ${existingProduct.stock} ${Utils.escapeHTML(existingProduct.unitLabel || 'ชิ้น')}</div>
                    </div>
                    <p style="margin:0 0 14px; font-size:14px; color:#475569;">ต้องการไปแก้ไขข้อมูลสินค้าที่ใช้บาร์โค้ดนี้เลยหรือไม่?</p>
                    <div style="display:flex; flex-direction:column; gap:8px;">
                        <button class="primary-btn" onclick="App.switchToEdit('${existingProduct.id}')">
                            ✏️ ไปแก้ไขสินค้านี้เลย
                        </button>
                        ${stockToAdd > 0 ? `
                        <button class="secondary-btn" onclick="App.combineStock('${existingProduct.id}', ${stockToAdd})">
                            📥 รวมสต็อกเดิม (เพิ่ม +${stockToAdd})
                        </button>` : ''}
                        <button class="secondary-btn" style="background:#fff; border:1px solid #cbd5e1; color:#334155;" onclick="document.getElementById('dup-warning-overlay').remove()">
                            ❌ ปิดหน้าต่างนี้
                        </button>
                    </div>
                </div>
            </div>
        `;
        document.body.insertAdjacentHTML('beforeend', warningHtml);
    },

    combineStock: async (id, addedQty) => {
        const product = App.state.products.find(p => p.id === id);
        if (product) {
            product.stock += addedQty;
            DB.saveProduct(product);
            await App.alert(`อัปเดตสต็อกเรียบร้อย!\n(รวมเป็น ${product.stock} ชิ้น)`);

            document.getElementById('dup-warning-overlay').remove();
            App.closeModals();
            App.renderView('stock');
        }
    },

    switchToEdit: (id) => {
        document.getElementById('dup-warning-overlay').remove();
        App.openProductModal(id);
    },

    openProductEditorToWholesale: (productId) => {
        const product = App.state.products.find(p => String(p.id) === String(productId));
        if (!product) return;
        App.closeModals();
        App.showProductModal(product);
        setTimeout(() => {
            const fields = document.getElementById('p-wholesale-fields');
            const chevron = document.getElementById('p-wholesale-chevron');
            if (fields) fields.style.display = 'flex';
            if (chevron) chevron.textContent = 'expand_less';
            const qtyInput = document.getElementById('p-wholesale-qty');
            if (qtyInput) {
                qtyInput.focus();
                qtyInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
            }
        }, 180);
    },

    toggleProductWholesaleSection: () => {
        const fields = document.getElementById('p-wholesale-fields');
        const chevron = document.getElementById('p-wholesale-chevron');
        if (!fields) return;
        const isHidden = fields.style.display === 'none';
        fields.style.display = isHidden ? 'flex' : 'none';
        if (chevron) chevron.textContent = isHidden ? 'expand_less' : 'expand_more';
    },

    calcStockPreview: () => {
        const packs = parseInt(document.getElementById('sc-packs').value) || 0;
        const perPack = parseInt(document.getElementById('sc-per-pack').value) || 0;
        document.getElementById('sc-total').textContent = packs * perPack;
    },

    setPackSize: (size) => {
        document.getElementById('sc-per-pack').value = size;
        App.calcStockPreview();
    },

    applyStockCalc: (isAdd) => {
        const packs = parseInt(document.getElementById('sc-packs').value) || 0;
        const perPack = parseInt(document.getElementById('sc-per-pack').value) || 0;
        const total = packs * perPack;

        if (total === 0) return;

        const stockInput = document.getElementById('p-stock');
        const current = parseInt(stockInput.value) || 0;

        if (isAdd) {
            stockInput.value = current + total;
        } else {
            stockInput.value = total;
        }

        // Hide panel after Apply
        document.getElementById('stock-calc-panel').classList.add('hidden');

        // Reset inputs
        document.getElementById('sc-packs').value = '';
        // Keep perPack as it might be reused
    },

    deleteProduct: async (id) => {
        if (await App.confirm('ต้องการลบสินค้านี้ใช่หรือไม่?')) {
            DB.deleteProduct(id);
            App.renderView('stock');
        }
    },

    openSupplierModal: (editId = null) => {
        App.closeModals(); // Prevent Overlap
        const suppliers = DB.getSuppliers();
        const s = editId ? suppliers.find(x => x.id === editId) : null;
        const modal = document.getElementById('product-modal'); // reuse modal
        const overlay = document.getElementById('modal-overlay');

        modal.innerHTML = `
            <h2>${s ? 'แก้ไขร้านค้า' : 'เพิ่มร้านค้าใหม่'}</h2>
            <form id="supplier-form" style="display:flex; flex-direction:column; gap:10px; margin-top:15px; max-height:70vh; overflow-y:auto; padding-right:5px;">
                <label>ชื่อร้านค้า</label>
                <input type="text" id="s-name" value="${s ? s.name : ''}" required style="padding:10px;">
                <label>ผู้ติดต่อ</label>
                <input type="text" id="s-contact" value="${s ? s.contact : ''}" style="padding:10px;">
                <label>เบอร์โทร</label>
                <input type="tel" id="s-phone" value="${s ? s.phone : ''}" required style="padding:10px;">
                
                <div style="margin-top:10px; padding:10px; background:#f8fafe; border-radius:8px; border:1px solid #e0ecff;">
                    <h3 style="margin-bottom:10px; font-size:14px; color:var(--primary-color);">📅 ตารางนัดหมายลงของ</h3>
                    <div style="display:flex; gap:10px; flex-wrap:wrap; margin-bottom:10px;">
                        <div style="flex:1; min-width:200px;">
                            <label style="font-size:12px;">วันนัดหมาย (เลือกได้หลายวัน)</label>
                            <div style="display:flex; flex-wrap:wrap; gap:8px; margin-top:5px; font-size:13px;">
                                ${['จันทร์', 'อังคาร', 'พุธ', 'พฤหัสบดี', 'ศุกร์', 'เสาร์', 'อาทิตย์'].map(day => `
                                    <label style="display:flex; align-items:center; gap:3px; cursor:pointer; background:white; padding:4px 8px; border-radius:4px; border:1px solid #ddd;">
                                        <input type="checkbox" name="s-schedule-day-chk" value="${day}" ${s && s.scheduleDay && s.scheduleDay.includes(day) ? 'checked' : ''}>
                                        ${day}
                                    </label>
                                `).join('')}
                            </div>
                        </div>
                        <div style="flex:1; min-width:100px;">
                            <label style="font-size:12px;">เวลา (โดยประมาณ)</label>
                            <input type="time" id="s-schedule-time" value="${s ? (s.scheduleTime || '') : ''}" style="width:100%; padding:8px;">
                        </div>
                    </div>
                    <div>
                        <label style="font-size:12px;">หมายเหตุ / ความถี่ (เช่น ทุกสัปดาห์, เดือนละครั้ง)</label>
                        <input type="text" id="s-schedule-note" value="${s ? (s.scheduleNote || '') : ''}" placeholder="เช่น ของลงทุกต้นเดือน" style="width:100%; padding:8px;">
                    </div>
                </div>

                <div style="display:flex; gap:10px; margin-top:15px;">
                    <button type="button" class="secondary-btn" onclick="App.closeModals()" style="flex:1;">ยกเลิก</button>
                    <button type="submit" class="primary-btn" style="flex:1;">บันทึก</button>
                </div>
            </form>
        `;

        document.getElementById('supplier-form').addEventListener('submit', async (e) => {
            e.preventDefault();
            const id = editId || Utils.generateId();
            const name = document.getElementById('s-name').value;
            const contact = document.getElementById('s-contact').value;
            const phone = document.getElementById('s-phone').value.trim();
            const checkedDays = Array.from(document.querySelectorAll('input[name="s-schedule-day-chk"]:checked')).map(cb => cb.value);
            const scheduleDay = checkedDays.join(', ');
            const scheduleTime = document.getElementById('s-schedule-time').value;
            const scheduleNote = document.getElementById('s-schedule-note').value;

            if (!/^0\d{8,9}$/.test(phone)) {
                await App.alert('เบอร์โทรศัพท์ไม่ถูกต้อง!\n- ต้องขึ้นต้นด้วย 0\n- มีความยาว 9 หรือ 10 หลัก\n- เป็นตัวเลขเท่านั้น');
                return;
            }

            DB.saveSupplier({ id, name, contact, phone, scheduleDay, scheduleTime, scheduleNote });
            App.closeModals();
            App.renderView('suppliers');
        });

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    deleteSupplier: async (id) => {
        if (await App.confirm('ลบร้านค้านี้? ข้อมูลราคาที่ผูกไว้จะหายไปด้วย')) {
            DB.deleteSupplier(id);
            App.renderView('suppliers');
        }
    },

    renderSupplierDetail: (id) => {
        const supplier = DB.getSuppliers().find(s => s.id === id);
        if (!supplier) return;

        // Find products linked to this supplier
        const allProducts = DB.getProducts();
        const suppliedProducts = allProducts.filter(p => {
            const prices = DB.getPricesByProduct(p.id);
            return prices.some(price => price.supplierId === id);
        });

        const modal = document.getElementById('product-modal'); // Re-use product modal container
        const overlay = document.getElementById('modal-overlay');

        modal.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:start;">
                <h2>${supplier.name}</h2>
                <button class="icon-btn" onclick="App.closeModals()"><span class="material-symbols-rounded">close</span></button>
            </div>
            <div style="margin-top:10px; color:#666;">
                <div><strong>ผู้ติดต่อ:</strong> ${supplier.contact || '-'}</div>
                <div><strong>โทรศัพท์:</strong> ${supplier.phone || '-'}</div>
            </div>
            
            <div style="display:flex; justify-content:space-between; align-items:center; margin-top:20px;">
                <h3 style="font-size:16px; margin:0;">สินค้าที่ส่ง (${suppliedProducts.length})</h3>
                <button class="primary-btn small" onclick="App.openLinkProductModal('${supplier.id}')">+ เพิ่มสินค้า</button>
            </div>
            <div style="max-height:300px; overflow-y:auto; margin-top:10px; border:1px solid #eee; border-radius:8px;">
                <table style="width:100%; border-collapse:collapse;">
                    <tbody>
                        ${suppliedProducts.map(p => {
            const priceInfo = DB.getPricesByProduct(p.id).find(pr => pr.supplierId === id);
            return `
                                <tr style="border-bottom:1px solid #eee;">
                                    <td style="padding:10px;">${p.name}</td>
                                    <td style="padding:10px; text-align:right;">
                                        ต้นทุน: ${priceInfo ? Utils.formatCurrency(priceInfo.buyPrice) : '-'} 
                                        /${priceInfo ? (priceInfo.unit === 'piece' ? 'ชิ้น' : priceInfo.unit) : '-'}
                                    </td>
                                </tr>
                            `;
        }).join('')}
                        ${suppliedProducts.length === 0 ? `
                            <tr>
                                <td colspan="2" style="padding:30px; text-align:center; color:#999; cursor:pointer;" onclick="App.openLinkProductModal('${supplier.id}')">
                                    <span class="material-symbols-rounded" style="font-size:32px; display:block; margin-bottom:5px;">add_circle</span>
                                    ไม่มีสินค้าที่ผูกไว้ (กดเพื่อเพิ่ม)
                                </td>
                            </tr>
                        ` : ''}
                    </tbody>
                </table>
            </div>
            
            <div style="margin-top:20px; text-align:right;">
                <button class="secondary-btn" onclick="App.closeModals()">ปิด</button>
            </div>
        `;

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    openLinkProductModal: (supplierId) => {
        App.closeModals(); // Prevent Overlap
        const modal = document.getElementById('product-modal');
        const overlay = document.getElementById('modal-overlay');
        const allProducts = DB.getProducts();

        modal.innerHTML = `
            <h2>เพิ่มสินค้าให้ร้านค้า</h2>
            <form id="link-form" style="display:flex; flex-direction:column; gap:10px; margin-top:15px;">
                <label>ค้นหาสินค้า (พิมพ์ชื่อหรือบาร์โค้ด)</label>
                <div style="position:relative;">
                     <input type="text" id="l-product-search" placeholder="พิมพ์เพื่อค้นหา..." 
                        style="width:100%; padding:10px;" 
                        onkeyup="App.searchLinkProduct(this.value)" autocomplete="off">
                     <input type="hidden" id="l-product">
                     <div id="l-search-results" class="hidden" 
                        style="position:absolute; top:100%; left:0; right:0; background:white; border:1px solid #ddd; border-top:none; max-height:200px; overflow-y:auto; z-index:100; box-shadow:0 4px 6px rgba(0,0,0,0.1);">
                     </div>
                </div>
                <div style="background:var(--neutral-100); padding:10px; border-radius:8px; border:1px solid var(--neutral-300);">
                    <label>หน่วยการซื้อ</label>
                    <select id="l-unit" style="width:100%; padding:8px; margin-bottom:10px;" onchange="App.togglePackInput()">
                         <option value="piece">ชิ้น (Piece)</option>
                         <option value="pack">แพ็ค (Pack)</option>
                         <option value="cartoon">ลัง (Carton)</option>
                    </select>

                    <div id="pack-size-group" style="display:none; margin-bottom:10px;">
                        <label>จำนวนในแพ็ค/ลัง (ชิ้น)</label>
                        <input type="number" id="l-pack-size" value="1" min="1" style="width:100%; padding:8px;">
                    </div>

                    <label id="l-price-label">ราคาซื้อ (บาท)</label>
                    <input type="number" step="0.01" id="l-buy-price" required style="width:100%;">
                    
                    <div style="margin-top:10px; text-align:right; font-weight:bold; color:var(--primary-color);">
                        ต้นทุนตกชิ้นละ: <span id="l-calc-cost">0.00</span> บาท
                    </div>
                </div>
                <div style="display:flex; gap:10px; margin-top:15px;">
                    <button type="button" class="secondary-btn" style="flex:1;" onclick="App.closeModals()">ยกเลิก</button>
                    <button type="submit" class="primary-btn" style="flex:1;">บันทึก</button>
                </div>
            </form>
        `;

        App.togglePackInput = () => {
            const unit = document.getElementById('l-unit').value;
            const sizeGroup = document.getElementById('pack-size-group');
            const priceLabel = document.getElementById('l-price-label');
            if (unit === 'piece') {
                sizeGroup.style.display = 'none';
                document.getElementById('l-pack-size').value = 1;
                priceLabel.textContent = 'ราคาต้นทุน (ต่อชิ้น)';
            } else {
                sizeGroup.style.display = 'block';
                priceLabel.textContent = `ราคายก${unit === 'pack' ? 'แพ็ค' : 'ลัง'}`;
            }
            App.calcUnitCost();
        };

        App.calcUnitCost = () => {
            const price = parseFloat(document.getElementById('l-buy-price').value) || 0;
            const size = parseFloat(document.getElementById('l-pack-size').value) || 1;
            const perUnit = size > 0 ? (price / size) : 0;
            document.getElementById('l-calc-cost').textContent = Utils.formatCurrency(perUnit);
        };

        document.getElementById('l-buy-price').addEventListener('input', App.calcUnitCost);
        document.getElementById('l-pack-size').addEventListener('input', App.calcUnitCost);

        document.getElementById('link-form').addEventListener('submit', (e) => {
            e.preventDefault();
            const productId = document.getElementById('l-product').value;
            if (!productId) {
                App.alert('กรุณาเลือกสินค้าจากรายการค้นหา');
                return;
            }
            const buyUnit = document.getElementById('l-unit').value;
            const packSize = parseFloat(document.getElementById('l-pack-size').value) || 1;
            const buyPrice = parseFloat(document.getElementById('l-buy-price').value) || 0;

            DB.saveSupplierPrice({ supplierId, productId, buyUnit, packSize, buyPrice });
            App.closeModals();
            App.renderSupplierDetail(supplierId);
        });

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    searchLinkProduct: (keyword) => {
        const resultsDiv = document.getElementById('l-search-results');
        if (!keyword || keyword.length < 1) {
            resultsDiv.classList.add('hidden');
            return;
        }

        const lower = keyword.toLowerCase();
        const matches = App.state.products.filter(p =>
            p.name.toLowerCase().includes(lower) ||
            p.barcode.includes(lower)
        ).slice(0, 10); // Limit to 10 results

        if (matches.length === 0) {
            resultsDiv.innerHTML = '<div style="padding:10px; color:#999; text-align:center;">ไม่พบสินค้า</div>';
        } else {
            resultsDiv.innerHTML = matches.map(p => `
                <div style="padding:10px; border-bottom:1px solid #eee; cursor:pointer;" 
                     onmouseover="this.style.background='#f9f9f9'" onmouseout="this.style.background='white'"
                     onclick="App.selectLinkProduct('${p.id}', '${p.name.replace(/'/g, "\\'")}', ${p.cost || 0})">
                    <div style="font-weight:bold;">${p.name}</div>
                    <div style="font-size:12px; color:#666;">${p.barcode} | ขาย: ${p.price}</div>
                </div>
            `).join('');
        }
        resultsDiv.classList.remove('hidden');
    },

    selectLinkProduct: (id, name, cost) => {
        document.getElementById('l-product').value = id;
        document.getElementById('l-product-search').value = name;
        document.getElementById('l-search-results').classList.add('hidden');

        // Auto-fill cost if available (as a hint)
        if (cost) {
            document.getElementById('l-buy-price').value = cost;
            App.calcUnitCost();
        }
    },

    // --- Variant Modal (Groups) ---
    openVariantModal: (groupName) => {
        const modal = document.getElementById('product-modal'); // reuse generic modal container
        const overlay = document.getElementById('modal-overlay');

        const variants = App.state.products.filter(p => p.group === groupName);

        modal.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
                <div style="display:flex; align-items:center; gap:10px;">
                    <h2>${groupName}</h2>
                    <button class="icon-btn" onclick="App.renameCategory('${groupName}')" style="color:var(--primary-color);">
                        <span class="material-symbols-rounded" style="font-size:18px;">edit</span>
                    </button>
                </div>
                <button class="icon-btn" onclick="App.closeModals()"><span class="material-symbols-rounded">close</span></button>
            </div>
            <div class="variant-grid" style="display:grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap:15px;">
                ${variants.map(p => `
                    <div class="product-card" onclick="App.addToCart(App.state.products.find(x => x.id === '${p.id}')); App.closeModals();" style="border:1px solid #eee;">
                        <div style="height:100px; background:#f9f9f9; display:flex; align-items:center; justify-content:center;">
                            ${p.image ? `<img src="${p.image}" style="width:100%; height:100%; object-fit:contain;">` : ''}
                        </div>
                        <div style="padding:10px;">
                            <div style="font-weight:bold; font-size:14px;">${p.name}</div>
                            <div style="color:var(--primary-color);">${Utils.formatCurrency(p.price)}</div>
                            <div style="font-size:12px; color:#666;">เหลือ ${p.stock}</div>
                        </div>
                    </div>
                `).join('')}
            </div>
            <button class="secondary-btn" style="width:100%; margin-top:20px;" onclick="App.closeModals()">ปิด</button>
        `;

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    renameCategory: (oldName) => {
        App.checkPin(async () => {
            const result = await App.prompt('ตั้งชื่อหมวดหมู่ใหม่:', oldName);
            if (result === null) return;
            const newName = result.trim();
            if (!newName || newName === oldName) return;

            // Update Products
            const products = App.state.products;
            let count = 0;
            products.forEach(p => {
                if (p.group === oldName) {
                    p.group = newName;
                    count++;
                }
            });

            if (count > 0) {
                // Update Group Image Key if exists
                const settings = DB.getSettings();
                if (settings.groupImages && settings.groupImages[oldName]) {
                    settings.groupImages[newName] = settings.groupImages[oldName];
                    delete settings.groupImages[oldName];
                    DB.saveSettings(settings);
                }

                DB.saveProducts(products);
                App.closeModals(); // Hide Variant Modal first
                App.renderView('pos'); // Refresh Grid

                setTimeout(async () => {
                    await App.alert(`เปลี่ยนชื่อหมวดหมู่เรียบร้อย (${count} รายการ)`);
                }, 100);
            }
        });
    },

    // --- Search & Scan Logic ---
    renderQuickSearchResults: (rawQuery) => {
        const panel = document.getElementById('quick-search-results');
        if (!panel) return;
        const query = String(rawQuery || '').trim().toLowerCase();
        if (!query || /^\d{6,18}$/.test(query)) {
            panel.classList.add('hidden');
            panel.innerHTML = '';
            return;
        }

        const matches = App.state.products
            .filter(p => (p.name || '').toLowerCase().includes(query) || (p.group || '').toLowerCase().includes(query))
            .sort((a, b) => {
                const aName = (a.name || '').toLowerCase();
                const bName = (b.name || '').toLowerCase();
                return Number(!aName.startsWith(query)) - Number(!bName.startsWith(query)) || aName.localeCompare(bName, 'th');
            })
            .slice(0, 12);
        const groups = [...new Set(matches.map(p => p.group).filter(Boolean))].slice(0, 4);
        if (!matches.length) {
            panel.innerHTML = `${App.state.voiceTranscript ? `<div class="quick-search-heard"><span class="material-symbols-rounded">hearing</span> ได้ยิน: “${Utils.escapeHTML(App.state.voiceTranscript)}”</div>` : ''}<div class="quick-search-empty">ไม่พบสินค้า — ลองพูดคำสั้นลง เช่น “โค้ก” หรือชื่อหมวดหมู่</div>`;
            panel.classList.remove('hidden');
            return;
        }

        panel.innerHTML = `
            ${App.state.voiceTranscript ? `<div class="quick-search-heard"><span class="material-symbols-rounded">hearing</span> ได้ยิน: “${Utils.escapeHTML(App.state.voiceTranscript)}”</div>` : ''}
            ${groups.length ? `<div class="quick-search-groups">${groups.map(group => `<button type="button" onclick="App.chooseQuickSearchCategory('${encodeURIComponent(group)}')">${Utils.escapeHTML(group)}</button>`).join('')}</div>` : ''}
            <div class="quick-search-products">${matches.map(p => `
                    <button type="button" class="quick-search-item"
                        onclick="if(App._stockLongPressTriggered){ App._stockLongPressTriggered=false; return; } App.selectQuickSearchProduct('${p.id}')"
                        oncontextmenu="return false;"
                        ontouchstart="App.startStockLongPress('${p.id}', true)" ontouchend="App.cancelStockLongPress()" ontouchmove="App.cancelStockLongPress()" ontouchcancel="App.cancelStockLongPress()"
                        onmousedown="App.startStockLongPress('${p.id}', true)" onmouseup="App.cancelStockLongPress()" onmouseleave="App.cancelStockLongPress()">
                        <span class="quick-search-thumb">${p.image ? `<img src="${p.image}" alt="">` : '<span class="material-symbols-rounded">inventory_2</span>'}</span>
                        <span class="quick-search-copy"><strong>${Utils.escapeHTML(p.name)}</strong><small>${Utils.escapeHTML(p.group || 'สินค้า')} · เหลือ ${Number(p.stock) || 0}</small></span>
                        <strong class="quick-search-price">${Utils.formatCurrency(p.price)}</strong>
                    </button>
                `).join('')}</div>
        `;
        panel.classList.remove('hidden');
    },

    selectQuickSearchProduct: (productId) => {
        const product = App.state.products.find(p => p.id === productId);
        if (product && DB.getSettings().scannerPriceCheckMode === true) {
            App.addPriceCheckItem(product, false);
            App.showScannerPriceResult(product, product.barcode || 'ค้นหาด้วยเสียง');
        } else if (product) {
            App.addToCart(product);
        }
        App.clearProductSearch();
    },

    chooseQuickSearchCategory: (encodedGroup) => {
        App.setQuickFilter(decodeURIComponent(encodedGroup));
        document.getElementById('quick-search-results')?.classList.add('hidden');
    },

    clearProductSearch: () => {
        App.state.searchQuery = '';
        App.state.voiceTranscript = '';
        if (App.elements.globalSearch) App.elements.globalSearch.value = '';
        App.renderQuickSearchResults('');
        if (App.state.currentView === 'pos') App.renderProductGrid();
    },

    updateVoiceSearchButton: () => {
        const button = document.getElementById('btn-voice-search');
        if (!button) return;
        button.classList.toggle('listening', App.state.voiceListening);
        button.setAttribute('aria-pressed', App.state.voiceListening ? 'true' : 'false');
        button.setAttribute('aria-label', App.state.voiceListening ? 'ปิดการฟังเสียง' : 'เปิดการฟังเสียงเพื่อค้นหาสินค้า');
        button.title = App.state.voiceListening ? 'กำลังฟังอยู่ — แตะเพื่อปิด' : 'แตะเพื่อเปิดฟังเสียงค้นหาสินค้า';
    },

    startVoiceSearch: () => {
        if (DB.getSettings().microphoneEnabled === false) {
            App.alert('ปิดการใช้ไมโครโฟนไว้ในเมนูบัญชี\nแตะแถบบัญชีแล้วเปิด “ค้นหาด้วยเสียง” ก่อน');
            return;
        }
        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) {
            App.alert('เครื่องนี้ยังไม่รองรับการค้นหาด้วยเสียง กรุณาพิมพ์ชื่อสินค้าแทน');
            return;
        }
        if (App.state.voiceListening) {
            App.state.voiceListening = false;
            App.updateVoiceSearchButton();
            if (App.voiceRecognition) {
                try { App.voiceRecognition.abort(); } catch (_) {}
            }
            return;
        }
        App.state.voiceListening = true;
        App.updateVoiceSearchButton();
        App.startVoiceRecognitionSession(SpeechRecognition);
    },

    startVoiceRecognitionSession: (SpeechRecognition) => {
        if (!App.state.voiceListening || document.visibilityState !== 'visible') return;
        const button = document.getElementById('btn-voice-search');
        const recognition = new SpeechRecognition();
        App.voiceRecognition = recognition;
        recognition.lang = 'th-TH';
        // Show candidates while the user is still speaking instead of waiting
        // for the speech service to finalize the whole phrase.
        recognition.interimResults = true;
        recognition.maxAlternatives = 1;
        recognition.continuous = true;
        recognition.onstart = () => App.updateVoiceSearchButton();
        recognition.onend = () => {
            if (App.voiceRecognition === recognition) App.voiceRecognition = null;
            if (App.state.voiceListening && document.visibilityState === 'visible') {
                setTimeout(() => App.startVoiceRecognitionSession(SpeechRecognition), 80);
            } else {
                App.updateVoiceSearchButton();
            }
        };
        recognition.onerror = event => {
            if (['not-allowed', 'service-not-allowed', 'audio-capture'].includes(event.error)) {
                App.state.voiceListening = false;
                App.updateVoiceSearchButton();
            }
        };
        recognition.onresult = (event) => {
            const spoken = Array.from(event.results || [])
                .slice(event.resultIndex || 0)
                .map(result => result?.[0]?.transcript || '')
                .join(' ')
                .trim();
            if (!spoken) return;
            App.state.voiceTranscript = spoken;
            App.elements.globalSearch.value = spoken;
            App.renderQuickSearchResults(spoken);
            App.elements.globalSearch.dispatchEvent(new Event('input', { bubbles: true }));
        };
        try { recognition.start(); } catch (_) {}
    },

    setupGlobalInput: () => {
        const input = App.elements.globalSearch;

        document.getElementById('btn-voice-search')?.addEventListener('click', App.startVoiceSearch);
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'hidden' && App.voiceRecognition) {
                try { App.voiceRecognition.abort(); } catch (_) {}
            } else if (document.visibilityState === 'visible' && App.state.voiceListening && !App.voiceRecognition) {
                const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
                if (SpeechRecognition) App.startVoiceRecognitionSession(SpeechRecognition);
            }
        });
        input.addEventListener('focus', () => App.renderQuickSearchResults(input.value));
        input.addEventListener('blur', () => setTimeout(() => document.getElementById('quick-search-results')?.classList.add('hidden'), 180));

        // 1. Standard Search Box Input
        let timeout = null;
        input.addEventListener('input', (e) => {
            clearTimeout(timeout);
            App.renderQuickSearchResults(e.target.value);
            timeout = setTimeout(() => {
                const val = e.target.value;
                App.state.searchQuery = val;
                // If pasted or typed manually fully
                if (/^\d{8,14}$/.test(val)) {
                    App.handleBarcodeScan(val);
                    input.value = '';
                    App.state.searchQuery = '';
                    App.renderQuickSearchResults('');
                } else {
                    if (App.state.currentView === 'pos') {
                        App.renderProductGrid();
                    } else if (App.state.currentView === 'stock') {
                        App.renderView('stock');
                    }
                }
            }, 300);
        });

        // 2. Global Keydown Listener (Robust Speed-Based)
        // Works even if input is focused (e.g. on-screen keyboard involved)
        let scanBuffer = '';
        let scanStartedAt = 0;
        let lastKeyTime = 0;

        document.addEventListener('keydown', (e) => {
            // Global Hotkeys
            if (e.key === 'F3') {
                e.preventDefault();
                App.showPriceCheckModal();
                return;
            }

            if (e.isComposing || e.ctrlKey || e.metaKey || e.altKey) return;
            const now = Date.now();
            const timeDiff = now - lastKeyTime;
            lastKeyTime = now;

            // Bluetooth scanners act like keyboards. Some budget/wireless scanners send
            // more slowly on Android or have wakeup latency, so allow up to 650ms between characters.
            if (timeDiff > 650) {
                scanBuffer = '';
                scanStartedAt = now;
            }

            if (Utils.isScannerTerminator(e.key)) {
                const elapsed = scanStartedAt ? now - scanStartedAt : 0;
                if (Utils.isLikelyScannerInput(scanBuffer, elapsed)) {
                    e.preventDefault();
                    e.stopPropagation();
                    console.log('Bluetooth/USB Scan Captured:', scanBuffer);

                    const checkInput = document.getElementById('check-input');
                    const modalOverlay = document.getElementById('modal-overlay');
                    const productModal = document.getElementById('product-modal');
                    if (checkInput && modalOverlay && !modalOverlay.classList.contains('hidden')) {
                        checkInput.value = scanBuffer;
                        checkInput.dispatchEvent(new Event('input', { bubbles: true }));
                        scanBuffer = '';
                        scanStartedAt = 0;
                        return;
                    }

                    // If Product Add/Edit Modal is open, fill the focused barcode field (or pack/piece barcode) directly!
                    if (productModal && modalOverlay && !modalOverlay.classList.contains('hidden') && !productModal.classList.contains('hidden')) {
                        const active = document.activeElement;
                        const pBarcode = document.getElementById('p-barcode');
                        const pPackBarcode = document.getElementById('p-pack-barcode');
                        let targetEl = null;
                        if (active === pPackBarcode || active === pBarcode || active?.id === 'p-parent-search') {
                            targetEl = active;
                        } else if (pBarcode && pBarcode.value.trim() && pPackBarcode) {
                            targetEl = pPackBarcode;
                        } else if (pBarcode) {
                            targetEl = pBarcode;
                        }
                        if (targetEl) {
                            targetEl.value = scanBuffer;
                            targetEl.dispatchEvent(new Event('input', { bubbles: true }));
                            App.playScanFeedback(true);
                            if (targetEl === pBarcode || targetEl === pPackBarcode) {
                                const currentProdId = document.getElementById('p-id')?.value || '';
                                const dup = App.findDuplicateBarcodeProduct(scanBuffer, currentProdId);
                                if (dup) App.showDuplicateBarcodePopup(dup, scanBuffer, 0);
                            }
                        }
                        scanBuffer = '';
                        scanStartedAt = 0;
                        return;
                    }

                    if (document.activeElement === App.elements.globalSearch) {
                        App.elements.globalSearch.value = '';
                        App.state.searchQuery = '';
                    }
                    App.handleBarcodeScan(scanBuffer);
                }
                scanBuffer = '';
                scanStartedAt = 0;
                return;
            }

            if (e.key.length === 1) {
                if (!scanBuffer) scanStartedAt = now;
                scanBuffer += e.key;
                if (scanBuffer.length > 32) {
                    scanBuffer = '';
                    scanStartedAt = 0;
                }
            }
        }, true); // Capture phase to intervene early

        // 3. Manual Trigger Button
        document.getElementById('btn-scan-trigger').addEventListener('click', App.openCameraScanner);
    },

    setupScannerPriceCheckMode: () => {
        const buttons = document.querySelectorAll('.price-check-mode-btn');
        if (!buttons.length) return;
        buttons.forEach(button => {
            if (button.dataset.ready === 'true') return;
            button.dataset.ready = 'true';
            button.addEventListener('click', App.toggleScannerPriceCheckMode);
        });
        document.addEventListener('visibilitychange', () => {
            if (document.visibilityState === 'visible' && DB.getSettings().scannerPriceCheckMode) {
                App.requestPriceCheckWakeLock();
            }
        });
        App.updateScannerPriceCheckButton();
        if (DB.getSettings().scannerPriceCheckMode) App.requestPriceCheckWakeLock();
    },

    updateScannerPriceCheckButton: () => {
        const enabled = DB.getSettings().scannerPriceCheckMode === true;
        document.querySelectorAll('.price-check-mode-btn').forEach(button => {
            button.classList.toggle('active', enabled);
            button.setAttribute('aria-pressed', enabled ? 'true' : 'false');
            button.setAttribute('aria-label', enabled ? 'ปิดโหมดสแกนเช็กราคา' : 'เปิดโหมดสแกนเช็กราคา');
            button.title = enabled ? 'กำลังเช็กราคา — สแกนแล้วไม่เข้าบิล' : 'เปิดโหมดสแกนเช็กราคา';
        });
    },

    requestPriceCheckWakeLock: async () => {
        if (!DB.getSettings().scannerPriceCheckMode || document.visibilityState !== 'visible') return false;
        if (!('wakeLock' in navigator)) return false;
        try {
            if (App.state.priceCheckWakeLock && !App.state.priceCheckWakeLock.released) return true;
            App.state.priceCheckWakeLock = await navigator.wakeLock.request('screen');
            App.state.priceCheckWakeLock.addEventListener('release', () => {
                App.state.priceCheckWakeLock = null;
            });
            return true;
        } catch (error) {
            console.warn('Screen Wake Lock unavailable:', error);
            return false;
        }
    },

    releasePriceCheckWakeLock: async () => {
        const lock = App.state.priceCheckWakeLock;
        App.state.priceCheckWakeLock = null;
        if (lock && !lock.released) {
            try { await lock.release(); } catch (_) {}
        }
    },

    toggleScannerPriceCheckMode: async () => {
        const enabled = DB.getSettings().scannerPriceCheckMode !== true;
        await DB.saveSettings({ scannerPriceCheckMode: enabled });
        App.updateScannerPriceCheckButton();
        if (enabled) {
            const wakeLockActive = await App.requestPriceCheckWakeLock();
            await App.alert(
                `เปิดโหมดสแกนเช็กราคาแล้ว\n\nยิงบาร์โค้ดจากเครื่องสแกนได้ทันที และสินค้าจะไม่ถูกเพิ่มเข้าบิล${wakeLockActive ? '\nระบบกำลังป้องกันหน้าจอดับ' : '\nเครื่องนี้ไม่อนุญาตให้เว็บป้องกันหน้าจอดับ กรุณาตั้งเวลาล็อกหน้าจอให้นานขึ้น'}`
            );
        } else {
            await App.releasePriceCheckWakeLock();
            App.closeModals();
            await App.alert('ปิดโหมดเช็กราคาแล้ว\nการสแกนในหน้าขายจะกลับไปเพิ่มสินค้าเข้าบิลตามปกติ');
        }
    },

    setupCameraScanner: () => {
        const overlay = document.getElementById('camera-scanner-overlay');
        if (!overlay || overlay.dataset.ready === 'true') return;
        overlay.dataset.ready = 'true';
        document.getElementById('btn-camera-close').addEventListener('click', App.closeCameraScanner);
        document.getElementById('btn-camera-switch').addEventListener('click', async () => {
            App.state.cameraScanner.facingEnvironment = !App.state.cameraScanner.facingEnvironment;
            await App.startCameraScanner();
        });
        document.getElementById('btn-camera-torch').addEventListener('click', App.toggleCameraTorch);
        document.getElementById('camera-scanner-form').addEventListener('submit', async (event) => {
            event.preventDefault();
            const input = document.getElementById('camera-scanner-input');
            const code = input.value.trim();
            if (!code) return;
            input.value = '';
            await App.acceptCameraBarcode(code, true);
        });
        overlay.addEventListener('click', event => {
            if (event.target === overlay) App.closeCameraScanner();
        });
    },

    setCameraScannerStatus: (message, type = '') => {
        const status = document.getElementById('camera-scanner-status');
        if (!status) return;
        status.textContent = message;
        status.className = 'camera-scanner-status' + (type ? ` ${type}` : '');
    },

    applyCameraScanOrientation: (orientation) => {
        const stage = document.querySelector('.camera-scanner-stage');
        const btn = document.getElementById('btn-camera-orient');
        const label = document.getElementById('label-camera-orient');
        const icon = document.getElementById('icon-camera-orient');
        if (!stage) return;
        const isVertical = orientation === 'vertical';
        stage.classList.toggle('vertical-scan', isVertical);
        if (btn) btn.classList.toggle('active-vert', isVertical);
        if (label) {
            label.textContent = isVertical ? 'สลับแนวนอน ↔' : 'สลับแนวตั้ง ↕';
        }
        if (icon) {
            icon.textContent = isVertical ? 'swap_horiz' : 'swap_vert';
        }
        App.setCameraScannerStatus(
            isVertical
                ? '🟢 โหมดสแกนแนวตั้ง ↕ (ทางเลือกสำหรับสินค้าทรงยาว)'
                : 'พร้อมสแกน',
            isVertical ? 'ok' : ''
        );
    },

    toggleCameraScanOrientation: () => {
        const stage = document.querySelector('.camera-scanner-stage');
        if (!stage) return;
        const isCurrentlyVertical = stage.classList.contains('vertical-scan');
        const nextOrient = isCurrentlyVertical ? 'horizontal' : 'vertical';
        App.applyCameraScanOrientation(nextOrient);
    },

    openCameraScanner: async () => {
        if (DB.getSettings().cameraEnabled === false) {
            await App.alert('ปิดการใช้กล้องไว้ในเมนูบัญชี\nแตะแถบบัญชีแล้วเปิด “กล้องสแกนบาร์โค้ด” ก่อน');
            return;
        }
        if ('speechSynthesis' in window) {
            try { if (window.speechSynthesis.paused) window.speechSynthesis.resume(); } catch (_) {}
        }
        try {
            if (screen.orientation && screen.orientation.lock) {
                screen.orientation.lock('portrait').catch(() => {});
            }
        } catch (_) {}
        const overlay = document.getElementById('camera-scanner-overlay');
        overlay.classList.remove('hidden');
        // Always default to standard horizontal; vertical is an optional toggle
        App.applyCameraScanOrientation('horizontal');
        App.hideCameraScanResult(true);
        App.state.cameraScanner.active = true;
        await App.startCameraScanner();
    },

    stopCameraScanner: () => {
        const scanner = App.state.cameraScanner;
        scanner.active = false;
        scanner.detecting = false;
        scanner.detectingNow = false;
        clearTimeout(scanner.detectionTimer);
        scanner.detectionTimer = null;
        if (scanner.reader) { try { scanner.reader.reset(); } catch (_) {} scanner.reader = null; }
        if (scanner.zxingMultiReader) { try { scanner.zxingMultiReader.reset(); } catch (_) {} scanner.zxingMultiReader = null; }
        if (scanner.stream) scanner.stream.getTracks().forEach(track => track.stop());
        scanner.stream = null;
        const video = document.getElementById('camera-scanner-video');
        if (video) video.srcObject = null;
    },

    closeCameraScanner: () => {
        App.stopCameraScanner();
        try {
            if (screen.orientation && screen.orientation.unlock) {
                screen.orientation.unlock();
            }
        } catch (_) {}
        document.getElementById('camera-scanner-overlay').classList.add('hidden');
        App.elements.globalSearch.focus();
    },

    startCameraScanner: async () => {
        App.stopCameraScanner();
        const scanner = App.state.cameraScanner;
        scanner.active = true;
        const video = document.getElementById('camera-scanner-video');
        const empty = document.getElementById('camera-scanner-empty');
        empty.classList.add('hidden');
        video.style.display = 'block';
        App.setCameraScannerStatus('กำลังเปิดกล้อง...');
        const constraints = {
            video: {
                facingMode: scanner.facingEnvironment ? { ideal: 'environment' } : 'user',
                width: { ideal: 1280, min: 640 },
                height: { ideal: 720, min: 480 },
                focusMode: { ideal: 'continuous' }
            },
            audio: false
        };
        try {
            // Pre-load ZXing if native BarcodeDetector not available
            if (!('BarcodeDetector' in window) && !window.ZXing) {
                App.setCameraScannerStatus('กำลังเตรียมตัวอ่านบาร์โค้ด...');
                await App.loadZXing();
            }

            // Attempt primary high-resolution constraints with a graceful fallback for specialized POS devices (like Sunmi V3)
            let stream = null;
            const openStreamWithTimeout = (c, timeoutMs = 3200) => {
                return new Promise((resolve, reject) => {
                    const timer = setTimeout(() => reject(new Error('CameraTimeout')), timeoutMs);
                    navigator.mediaDevices.getUserMedia(c)
                        .then(s => { clearTimeout(timer); resolve(s); })
                        .catch(err => { clearTimeout(timer); reject(err); });
                });
            };

            try {
                stream = await openStreamWithTimeout(constraints, 3200);
            } catch (primaryErr) {
                console.warn('Primary camera constraints failed or timed out, trying compatible fallback:', primaryErr);
                try {
                    // Fallback 1: Keep requested facingMode without rigid min resolution or focus constraints
                    stream = await openStreamWithTimeout({
                        video: { facingMode: scanner.facingEnvironment ? { ideal: 'environment' } : 'user' },
                        audio: false
                    }, 2500);
                } catch (_) {
                    // Fallback 2: Any default video device supported by the hardware
                    stream = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
                }
            }

            if (!scanner.active) {
                if (stream) stream.getTracks().forEach(t => t.stop());
                return;
            }

            scanner.stream = stream;
            video.srcObject = scanner.stream;
            video.setAttribute('playsinline', 'true');
            video.muted = true;
            await video.play();

            // Prepare native BarcodeDetector if available
            if ('BarcodeDetector' in window) {
                try {
                    scanner.detector ||= new BarcodeDetector({ formats: ['ean_13','ean_8','upc_a','upc_e','code_128','code_39','itf','qr_code'] });
                } catch (_) {
                    scanner.detector = null;
                }
            }

            // Prepare ZXing MultiFormatReader (universal fallback & primary for iOS Safari)
            if (!scanner.zxingMultiReader && window.ZXing) {
                const hints = new Map();
                if (window.ZXing.DecodeHintType) {
                    hints.set(window.ZXing.DecodeHintType.POSSIBLE_FORMATS, [
                        window.ZXing.BarcodeFormat.EAN_13,
                        window.ZXing.BarcodeFormat.EAN_8,
                        window.ZXing.BarcodeFormat.UPC_A,
                        window.ZXing.BarcodeFormat.UPC_E,
                        window.ZXing.BarcodeFormat.CODE_128,
                        window.ZXing.BarcodeFormat.CODE_39,
                        window.ZXing.BarcodeFormat.ITF,
                        window.ZXing.BarcodeFormat.QR_CODE
                    ]);
                    hints.set(window.ZXing.DecodeHintType.TRY_HARDER, true);
                }
                scanner.zxingMultiReader = new window.ZXing.MultiFormatReader();
                scanner.zxingMultiReader.setHints(hints);
            }

            scanner.detecting = true;
            App.setCameraScannerStatus('พร้อมสแกน', 'ok');
            App.detectCameraBarcode();
        } catch (error) {
            console.error('Camera scanner error:', error);
            video.style.display = 'none';
            empty.classList.remove('hidden');
            App.setCameraScannerStatus(error.name === 'NotAllowedError' ? 'ไม่ได้รับอนุญาตให้ใช้กล้อง' : 'เปิดกล้องไม่ได้ ใช้ช่องกรอกบาร์โค้ดแทนได้', 'error');
            document.getElementById('camera-scanner-input').focus();
        }
    },

    loadExternalScript: (src) => {
        App._scriptPromises ||= {};
        if (App._scriptPromises[src]) return App._scriptPromises[src];
        App._scriptPromises[src] = new Promise((resolve, reject) => {
            const existing = document.querySelector(`script[src="${src}"]`);
            if (existing?.dataset.loaded === 'true') return resolve();
            const script = existing || document.createElement('script');
            script.src = src;
            script.async = true;
            script.onload = () => { script.dataset.loaded = 'true'; resolve(); };
            script.onerror = () => reject(new Error(`โหลด ${src} ไม่สำเร็จ`));
            if (!existing) document.head.appendChild(script);
        });
        return App._scriptPromises[src];
    },

    loadFirebaseSdkInBackground: async () => {
        try {
            await App.loadExternalScript('https://www.gstatic.com/firebasejs/10.9.0/firebase-app-compat.js');
            await Promise.all([
                App.loadExternalScript('https://www.gstatic.com/firebasejs/10.9.0/firebase-auth-compat.js'),
                App.loadExternalScript('https://www.gstatic.com/firebasejs/10.9.0/firebase-firestore-compat.js')
            ]);
            DB.initializeFirebase();
        } catch (error) {
            console.error('Firebase background load error:', error);
        }
    },

    loadZXing: async () => {
        if (window.ZXing) return window.ZXing;
        await App.loadExternalScript('https://unpkg.com/@zxing/library@0.21.3/umd/index.min.js');
        if (!window.ZXing) throw new Error('โหลดตัวอ่านบาร์โค้ดไม่สำเร็จ');
        return window.ZXing;
    },

    preloadScannerFallback: () => {
        if ('BarcodeDetector' in window || window.ZXing) return;
        const preload = () => App.loadZXing().catch(error => console.warn('Scanner preload error:', error));
        if ('requestIdleCallback' in window) requestIdleCallback(preload, { timeout: 2500 });
        else setTimeout(preload, 1200);
    },

    detectCameraBarcode: async () => {
        const scanner = App.state.cameraScanner;
        const video = document.getElementById('camera-scanner-video');
        if (!scanner.active || !scanner.detecting) return;
        if (scanner.detectingNow) return;
        const modalOverlay = document.getElementById('modal-overlay');
        if (modalOverlay && !modalOverlay.classList.contains('hidden')) {
            scanner.detectionTimer = setTimeout(App.detectCameraBarcode, 150);
            return;
        }
        scanner.detectingNow = true;

        try {
            if (video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0) {
                const vw = video.videoWidth;
                const vh = video.videoHeight;
                const stage = document.querySelector('.camera-scanner-stage');
                const stageW = stage?.clientWidth || 390;
                const stageH = stage?.clientHeight || 360;
                const isVerticalMode = stage?.classList.contains('vertical-scan');

                // Helper to decode a canvas using native BarcodeDetector or ZXing
                const decodeCanvas = async (canvas) => {
                    if (!canvas || canvas.width === 0 || canvas.height === 0) return null;
                    // 1. Native BarcodeDetector (Chrome/Android)
                    if (scanner.detector) {
                        try {
                            const results = await scanner.detector.detect(canvas);
                            if (results && results[0]?.rawValue) {
                                return results[0].rawValue;
                            }
                        } catch (_) {}
                    }
                    // 2. ZXing MultiFormatReader (iOS Safari & fallback)
                    if (scanner.zxingMultiReader && window.ZXing) {
                        try {
                            const lum = new window.ZXing.HTMLCanvasElementLuminanceSource(canvas);
                            const bin = new window.ZXing.HybridBinarizer(lum);
                            const bitmap = new window.ZXing.BinaryBitmap(bin);
                            const res = scanner.zxingMultiReader.decode(bitmap);
                            if (res && res.getText()) {
                                return res.getText();
                            }
                        } catch (_) {
                        } finally {
                            try { scanner.zxingMultiReader.reset(); } catch (_) {}
                        }
                    }
                    return null;
                };

                // Compute exact optical Region of Interest (ROI) corresponding to the viewfinder frame
                const scale = Math.max(stageW / vw, stageH / vh);
                const dispW = vw * scale;
                const dispH = vh * scale;
                const offsetX = (dispW - stageW) / 2;
                const offsetY = (dispH - stageH) / 2;

                const frameW = isVerticalMode ? 140 : Math.min(stageW * 0.88, 380);
                const frameH = isVerticalMode ? stageH * 0.76 : 200;
                const frameX = (stageW - frameW) / 2;
                const frameY = (stageH - frameH) / 2;

                // Add 15% padding so barcodes slightly outside the frame are captured
                const padW = frameW * 0.15;
                const padH = frameH * 0.15;

                const roiXInDisp = Math.max(0, frameX - padW + offsetX);
                const roiYInDisp = Math.max(0, frameY - padH + offsetY);
                const roiWInDisp = frameW + padW * 2;
                const roiHInDisp = frameH + padH * 2;

                // Convert to raw camera sensor pixels (at native 1:1 optical resolution!)
                const cropX = Math.max(0, Math.round(roiXInDisp / scale));
                const cropY = Math.max(0, Math.round(roiYInDisp / scale));
                const cropW = Math.min(vw - cropX, Math.round(roiWInDisp / scale));
                const cropH = Math.min(vh - cropY, Math.round(roiHInDisp / scale));

                // 1. High-Resolution Normal Crop Canvas (0 deg)
                if (!scanner._canvasCrop) {
                    scanner._canvasCrop = document.createElement('canvas');
                    scanner._ctxCrop = scanner._canvasCrop.getContext('2d', { willReadFrequently: true });
                }
                if (scanner._canvasCrop.width !== cropW || scanner._canvasCrop.height !== cropH) {
                    scanner._canvasCrop.width = cropW;
                    scanner._canvasCrop.height = cropH;
                }
                scanner._ctxCrop.drawImage(video, cropX, cropY, cropW, cropH, 0, 0, cropW, cropH);

                // Pass 1: Test high-res crop (Normal 0°) - matches standard upright products (like cans and boxes)
                let code = await decodeCanvas(scanner._canvasCrop);

                // Pass 2: If not found, test high-res crop rotated 90° (matches rotated barcodes / pouches)
                if (!code) {
                    if (!scanner._canvasCropRot) {
                        scanner._canvasCropRot = document.createElement('canvas');
                        scanner._ctxCropRot = scanner._canvasCropRot.getContext('2d', { willReadFrequently: true });
                    }
                    if (scanner._canvasCropRot.width !== cropH || scanner._canvasCropRot.height !== cropW) {
                        scanner._canvasCropRot.width = cropH;
                        scanner._canvasCropRot.height = cropW;
                    }
                    const ctxRot = scanner._ctxCropRot;
                    ctxRot.save();
                    ctxRot.translate(cropH / 2, cropW / 2);
                    ctxRot.rotate(90 * Math.PI / 180);
                    ctxRot.drawImage(scanner._canvasCrop, -cropW / 2, -cropH / 2);
                    ctxRot.restore();

                    code = await decodeCanvas(scanner._canvasCropRot);
                }

                // Pass 3 (Fallback): If still not found, check full-frame (for barcodes outside the box)
                if (!code && (!scanner._lastFullFrameAt || Date.now() - scanner._lastFullFrameAt > 200)) {
                    scanner._lastFullFrameAt = Date.now();
                    const maxDim = 800;
                    const fScale = Math.min(1, maxDim / Math.max(vw, vh));
                    const fsw = Math.round(vw * fScale);
                    const fsh = Math.round(vh * fScale);
                    if (!scanner._canvasFull) {
                        scanner._canvasFull = document.createElement('canvas');
                        scanner._ctxFull = scanner._canvasFull.getContext('2d', { willReadFrequently: true });
                    }
                    if (scanner._canvasFull.width !== fsw || scanner._canvasFull.height !== fsh) {
                        scanner._canvasFull.width = fsw;
                        scanner._canvasFull.height = fsh;
                    }
                    scanner._ctxFull.drawImage(video, 0, 0, fsw, fsh);
                    code = await decodeCanvas(scanner._canvasFull);
                }

                if (code) {
                    await App.acceptCameraBarcode(code);
                }
            }
        } catch (_) {}
        finally {
            scanner.detectingNow = false;
            scanner.lastDetectionAt = Date.now();
        }

        if (scanner.active && scanner.detecting) {
            scanner.detectionTimer = setTimeout(App.detectCameraBarcode, 30);
        }
    },

    acceptCameraBarcode: async (rawCode, isManual = false) => {
        const code = String(rawCode || '').trim();
        if (!code) return;
        const scanner = App.state.cameraScanner;
        const now = Date.now();
        if (!isManual && scanner.lastCode === code && now - scanner.lastAt < 1200) return;
        scanner.lastCode = code;
        scanner.lastAt = now;
        if (App._scanTargetInputId) {
            const targetId = App._scanTargetInputId;
            App._scanTargetInputId = null;
            const targetInput = document.getElementById(targetId);
            if (targetInput) {
                targetInput.value = code;
                targetInput.dispatchEvent(new Event('input', { bubbles: true }));
            }
            App.playScanFeedback(true);
            App.closeCameraScanner();
            const currentProdId = document.getElementById('p-id')?.value || '';
            const dup = App.findDuplicateBarcodeProduct(code, currentProdId);
            if (dup) {
                App.showDuplicateBarcodePopup(dup, code, 0);
            }
            return;
        }
        App.setCameraScannerStatus(`อ่านบาร์โค้ด ${code} — กำลังตรวจสอบ...`);
        await App.handleBarcodeScan(code);
        if (scanner.active && !DB.getSettings().scannerPriceCheckMode) {
            setTimeout(() => {
                if (scanner.active) App.setCameraScannerStatus('พร้อมสแกน', 'ok');
            }, 1000);
        }
    },

    playScanFeedback: (success = true) => {
        if (navigator.vibrate) navigator.vibrate(success ? [45, 35, 75] : [120, 60, 120]);
        try {
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!AudioContextClass) return;
            const context = new AudioContextClass();
            const oscillator = context.createOscillator();
            const gain = context.createGain();
            oscillator.type = 'sine';
            oscillator.frequency.value = success ? 880 : 220;
            gain.gain.setValueAtTime(0.08, context.currentTime);
            gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + 0.12);
            oscillator.connect(gain);
            gain.connect(context.destination);
            oscillator.start();
            oscillator.stop(context.currentTime + 0.12);
            oscillator.onended = () => context.close();
        } catch (_) {}
    },

    setupSpeechSynthesis: () => {
        App.updateVoicePriceButton();
        if (!('speechSynthesis' in window)) return;
        const synth = window.speechSynthesis;
        if (synth.onvoiceschanged !== undefined) {
            synth.onvoiceschanged = () => {
                try { synth.getVoices(); } catch (_) {}
            };
        }
        // One-time user gesture unlock for iOS Safari / WebKit audio engine
        const unlock = () => {
            try {
                if (synth.paused) synth.resume();
                const dummy = new SpeechSynthesisUtterance('');
                dummy.volume = 0;
                synth.speak(dummy);
            } catch (_) {}
        };
        document.addEventListener('click', unlock, { capture: true, once: true, passive: true });
        document.addEventListener('touchstart', unlock, { capture: true, once: true, passive: true });
    },

    speakPrice: (price, force = false) => {
        if (DB.getSettings().voicePriceSpeechEnabled === false) return;
        if (!('speechSynthesis' in window)) return;
        
        if (!force) {
            const paymentModal = document.getElementById('payment-modal');
            const isPaymentOpen = paymentModal && !paymentModal.classList.contains('hidden');
            if (isPaymentOpen) return;
        }

        try {
            const synth = window.speechSynthesis;
            if (synth.paused) synth.resume();
            synth.cancel();

            const num = Number(price) || 0;
            const text = `${num % 1 === 0 ? num : Utils.formatCurrency(num)} บาท`;

            clearTimeout(App._speechTimer);
            App._speechTimer = setTimeout(() => {
                try {
                    if (synth.paused) synth.resume();
                    const utterance = new SpeechSynthesisUtterance(text);
                    utterance.lang = 'th-TH';
                    utterance.rate = 1.05;
                    utterance.pitch = 1.0;
                    utterance.volume = 1.0;

                    const voices = synth.getVoices ? synth.getVoices() : [];
                    const thaiVoice = voices.find(v => v.lang && (v.lang.toLowerCase().startsWith('th') || v.lang.toLowerCase().includes('th-th') || v.lang.toLowerCase().includes('th_th')));
                    if (thaiVoice) utterance.voice = thaiVoice;

                    // Keep a global reference to prevent GC cutting speech short on mobile/Safari
                    App._currentPriceUtterance = utterance;
                    utterance.onend = () => { if (App._currentPriceUtterance === utterance) App._currentPriceUtterance = null; };
                    utterance.onerror = () => { if (App._currentPriceUtterance === utterance) App._currentPriceUtterance = null; };

                    synth.speak(utterance);
                } catch (_) {}
            }, 50);
        } catch (_) {}
    },

    toggleVoicePriceSpeech: async () => {
        const current = DB.getSettings().voicePriceSpeechEnabled !== false;
        const next = !current;
        await DB.saveSettings({ voicePriceSpeechEnabled: next });
        App.updateVoicePriceButton();
        if (next) {
            App.speakPrice(10, true);
        }
    },

    updateVoicePriceButton: () => {
        const enabled = DB.getSettings().voicePriceSpeechEnabled !== false;
        const btn = document.getElementById('btn-toggle-voice-price');
        const label = document.getElementById('voice-price-label');
        document.querySelectorAll('.voice-price-icon, #voice-price-icon').forEach(icon => {
            icon.textContent = enabled ? 'volume_up' : 'volume_off';
        });
        if (btn) {
            btn.classList.toggle('active', enabled);
            btn.setAttribute('aria-pressed', enabled ? 'true' : 'false');
            btn.title = enabled ? 'เสียงอ่านราคา: เปิดอยู่ (แตะเพื่อปิด)' : 'เสียงอ่านราคา: ปิดอยู่ (แตะเพื่อเปิด)';
        }
        if (label) {
            label.textContent = enabled ? 'เสียงราคา' : 'ปิดเสียง';
        }
    },

    hideCameraScanResult: (immediate = false) => {
        const result = document.getElementById('camera-scan-result');
        if (!result) return;
        clearTimeout(App.state.cameraScanner.resultTimer);
        clearTimeout(App.state.cameraScanner.resultCleanupTimer);
        const cleanup = () => {
            result.className = 'camera-scan-result';
            result.innerHTML = '';
            result.onclick = null;
            result.onkeydown = null;
            result.removeAttribute('role');
            result.removeAttribute('tabindex');
            result.removeAttribute('aria-label');
        };
        if (immediate || !result.classList.contains('visible')) cleanup();
        else {
            result.classList.add('leaving');
            App.state.cameraScanner.resultCleanupTimer = setTimeout(cleanup, 220);
        }
    },

    showCameraScanResult: (product, barcode, options = {}) => {
        const result = document.getElementById('camera-scan-result');
        if (!result) return;
        clearTimeout(App.state.cameraScanner.resultTimer);

        const cartItem = App.state.cart.find(item => item.id === product.id);
        const cartQty = cartItem?.qty || 0;
        const stock = Number(product.stock) || 0;
        const projectedStock = stock - cartQty;
        const addedQty = options.addedQty || 0;
        const addedToCart = options.addedToCart === true;
        const imageHtml = product.image
            ? `<img src="${product.image}" alt="">`
            : '<span class="material-symbols-rounded">inventory_2</span>';

        result.innerHTML = `
            <div class="camera-scan-result-image">${imageHtml}</div>
            <div class="camera-scan-result-body">
                <div style="display:flex; justify-content:space-between; align-items:center;">
                    <div class="camera-scan-result-state">
                        <span class="camera-scan-result-check material-symbols-rounded">${addedToCart ? 'check_circle' : 'qr_code_scanner'}</span>
                        ${addedToCart ? `เพิ่มเข้าบิลแล้ว +${addedQty}` : 'พบสินค้าในระบบ'}
                    </div>
                    <button type="button" class="voice-price-toggle-inline" onclick="event.stopPropagation(); App.toggleVoicePriceSpeech();" title="เปิด/ปิดเสียงอ่านราคา" style="background:rgba(0,0,0,0.06); border:none; border-radius:50%; width:30px; height:30px; display:flex; align-items:center; justify-content:center; cursor:pointer; color:#475569;">
                        <span class="material-symbols-rounded voice-price-icon" style="font-size:18px;">${DB.getSettings().voicePriceSpeechEnabled !== false ? 'volume_up' : 'volume_off'}</span>
                    </button>
                </div>
                <div class="camera-scan-result-name">${Utils.escapeHTML(product.name)}</div>
                <div class="camera-scan-result-code">${Utils.escapeHTML(barcode)}</div>
                <div class="camera-scan-result-facts">
                    <strong>${Utils.formatCurrency(product.price)}</strong>
                    ${addedToCart ? `<span>ในบิล ${cartQty} ชิ้น</span>` : ''}
                    <span class="${projectedStock < 0 ? 'danger' : ''}">
                        ${addedToCart ? 'เหลือหลังบิล' : 'คงเหลือ'} ${addedToCart ? projectedStock : stock} ${product.unitLabel || 'ชิ้น'}
                    </span>
                </div>
                <div class="camera-scan-result-action">
                    <span class="material-symbols-rounded">edit</span>
                    แตะเพื่อแก้ไขสินค้า — เริ่มที่ราคาขาย
                    <span class="material-symbols-rounded">chevron_right</span>
                </div>
            </div>`;
        result.className = 'camera-scan-result visible success';
        result.setAttribute('role', 'button');
        result.setAttribute('tabindex', '0');
        result.setAttribute('aria-label', `แก้ไข ${product.name} เริ่มที่ราคาขาย`);
        result.onclick = () => App.openScannedProductEditor(product.id);
        result.onkeydown = event => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                App.openScannedProductEditor(product.id);
            }
        };
        const stage = document.querySelector('.camera-scanner-stage');
        if (stage) {
            stage.classList.remove('scan-success');
            requestAnimationFrame(() => stage.classList.add('scan-success'));
            setTimeout(() => stage.classList.remove('scan-success'), 620);
        }
        App.speakPrice(product.price);
        App.state.cameraScanner.resultTimer = setTimeout(() => App.hideCameraScanResult(false), 4200);
    },

    openScannedProductEditor: (productId) => {
        const product = App.state.products.find(item => String(item.id) === String(productId));
        if (!product) {
            App.alert('ไม่พบข้อมูลสินค้าที่ต้องการแก้ไข');
            return;
        }
        App.hideCameraScanResult(true);
        if (App.state.cameraScanner.active) App.closeCameraScanner();
        App.renderView('stock');
        setTimeout(() => {
            App.openProductModal(product.id);
            setTimeout(() => {
                const priceInput = document.getElementById('p-price');
                if (priceInput) {
                    priceInput.focus();
                    priceInput.select();
                    priceInput.scrollIntoView({ behavior: 'smooth', block: 'center' });
                }
            }, 160);
        }, 80);
    },

    toggleCameraTorch: async () => {
        const scanner = App.state.cameraScanner;
        const track = scanner.stream?.getVideoTracks?.()[0];
        const capabilities = track?.getCapabilities?.() || {};
        if (!track || !capabilities.torch) { App.setCameraScannerStatus('กล้องนี้ไม่รองรับไฟฉาย', 'error'); return; }
        scanner.torchOn = !scanner.torchOn;
        try { await track.applyConstraints({ advanced: [{ torch: scanner.torchOn }] }); }
        catch (_) { scanner.torchOn = false; App.setCameraScannerStatus('เปิดไฟฉายไม่ได้', 'error'); }
    },

    handleBarcodeScan: async (barcode) => {
        const match = DB.getProductByBarcode(barcode);

        // Hands-free price-check mode is intentionally isolated from sales.
        // A scanner can keep sending keyboard input while this result modal is open.
        if (DB.getSettings().scannerPriceCheckMode === true) {
            if (match) {
                App.addPriceCheckItem(match.product, match.isPack);
                App.showScannerPriceResult(match.product, barcode, { isPack: match.isPack });
                App.playScanFeedback(true);
            } else {
                App.showScannerPriceNotFound(barcode);
                App.playScanFeedback(false);
            }
            return;
        }

        if (match) {
            const product = match.product;
            const isPack = match.isPack;

            if (!App.state.cameraScanner.active) App.showProductFlash(product, isPack);

            let addedQty = 0;

            if (App.state.currentView === 'pos') {
                if (isPack) {
                    // Safe UX: Prompt before adding massive amounts
                    const packQty = product.wholesaleQty || 1;
                    if (await App.confirm(`🛒 คุณสแกนบาร์โค้ดลัง:\n\nต้องการเพิ่ม "${product.name}"\nจำนวน 1 ลัง (${packQty} ชิ้น) ลงตะกร้าใช่หรือไม่?`)) {
                        for (let i = 0; i < packQty; i++) {
                            await App.addToCart(product, true);
                        }
                        addedQty = packQty;
                    }
                } else {
                    // Normal piece scan
                    await App.addToCart(product, true); // True = fromScan
                    addedQty = 1;
                }
            }

            if (App.state.cameraScanner.active) {
                App.showCameraScanResult(product, barcode, {
                    addedQty,
                    addedToCart: App.state.currentView === 'pos' && addedQty > 0
                });
                App.setCameraScannerStatus(
                    addedQty > 0
                        ? `เพิ่ม ${product.name} ลงบิลแล้ว • ในบิล ${App.state.cart.find(item => item.id === product.id)?.qty || 0} ชิ้น`
                        : `พบ ${product.name} • ${Utils.formatCurrency(product.price)}`,
                    'ok'
                );
                App.playScanFeedback(true);
            }
            // In Stock/Other views: if scanned a carton/pack barcode in Stock view, open quick Receive Carton popup!
            if (App.state.currentView === 'stock') {
                if (isPack) {
                    if (App.state.cameraScanner.active) App.closeCameraScanner();
                    App.promptReceivePackStock(product);
                    return;
                }
                // Try to find the element
                let el = document.getElementById(`stock-item-${product.id}`);

                // If not found, it might be filtered out - reset view
                if (!el) {
                    App.state.searchQuery = '';
                    App.state.stockTab = 'all';
                    App.renderView('stock');
                    // Wait for render
                    setTimeout(() => {
                        el = document.getElementById(`stock-item-${product.id}`);
                        if (el) {
                            el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                            el.classList.add('row-highlight-flash');
                            setTimeout(() => el.classList.remove('row-highlight-flash'), 2000);
                        }
                    }, 100);
                } else {
                    // Found immediately
                    el.scrollIntoView({ behavior: 'smooth', block: 'center' });
                    el.classList.add('row-highlight-flash');
                    setTimeout(() => el.classList.remove('row-highlight-flash'), 2000);
                }
            }
        } else {
            App.setCameraScannerStatus(`ไม่พบสินค้า: ${barcode}`, 'error');
            App.playScanFeedback(false);
            // The camera overlay sits above regular dialogs. Stop and close it
            // first so the quick-sale/add-product choices are immediately visible.
            if (App.state.cameraScanner.active) App.closeCameraScanner();
            const notFoundHtml = `
                <div id="not-found-overlay" style="position:fixed; inset:0; background:rgba(0,0,0,0.5); z-index:2000; display:flex; align-items:center; justify-content:center;">
                    <div style="background:white; padding:20px; border-radius:10px; width:90%; max-width:400px; text-align:center; box-shadow:0 4px 20px rgba(0,0,0,0.3);">
                        <div style="font-size:48px; margin-bottom:10px;">⚠️</div>
                        <h3 style="margin-bottom:10px;">ไม่พบสินค้า ${barcode}</h3>
                        <p style="margin-bottom:15px; font-size:14px; color:#555;">ยังไม่มีสินค้านี้ในระบบ คุณต้องการทำอะไร?</p>
                        
                        <div style="background:#fff3cd; padding:15px; border-radius:8px; margin-bottom:15px; text-align:left; border:1px solid #ffeeba;">
                            <label style="font-size:14px; font-weight:bold; color:#856404; display:block; margin-bottom:5px;">⚡ ขายด่วน (ระบุราคาขาย)</label>
                            <div style="display:flex; gap:10px;">
                                <input type="number" id="quick-sell-price" placeholder="ราคา (บาท)" style="flex:1; padding:8px; border:1px solid #ddd; border-radius:4px; font-size:16px;">
                                <button class="primary-btn" onclick="App.doQuickSell('${barcode}')">ขายด่วนเลย</button>
                            </div>
                        </div>

                        <div style="display:flex; flex-direction:column; gap:8px;">
                            <button class="primary-btn" data-barcode="${Utils.escapeHTML(barcode)}" onclick="App.openQuickStockAdd(this.dataset.barcode)">
                                📦 เพิ่มสินค้าเข้าสต็อกแบบรวดเร็ว
                            </button>
                            <button class="secondary-btn" onclick="App.goToAddProduct('${barcode}')">
                                ➕ ไปหน้าเพิ่มสินค้าแบบละเอียด
                            </button>
                            <button class="secondary-btn" style="background:#fff; border:1px solid #ddd;" onclick="document.getElementById('not-found-overlay').remove()">
                                ❌ ยกเลิก
                            </button>
                        </div>
                    </div>
                </div>
            `;
            document.body.insertAdjacentHTML('beforeend', notFoundHtml);

            setTimeout(() => {
                const input = document.getElementById('quick-sell-price');
                if (input) {
                    input.focus();
                    input.onkeydown = (e) => {
                        if (e.key === 'Enter') App.doQuickSell(barcode);
                    };
                }
            }, 100);
        }
    },

    doQuickSell: (barcode) => {
        const input = document.getElementById('quick-sell-price');
        const price = parseFloat(input.value);
        if (isNaN(price) || price <= 0) {
            App.alert('กรุณาระบุราคาขายที่ถูกต้อง');
            return;
        }

        const newQuickProduct = {
            id: barcode, // Important: use the barcode as ID so editing it later works easily
            barcode: barcode,
            name: `(ขายด่วน) ${barcode}`,
            price: price,
            cost: 0,
            stock: 0,
            isQuick: true,
            hasBarcode: true,
            internalCode: null,
            entryDate: new Date().toISOString().split('T')[0],
            updatedAt: Date.now()
        };

        DB.saveProduct(newQuickProduct);
        App.state.products = DB.getProducts(); // Refresh state

        // Add to cart
        const addedProduct = App.state.products.find(p => p.id === barcode);
        App.addToCart(addedProduct, true);

        document.getElementById('not-found-overlay').remove();
    },

    goToAddProduct: (barcode) => {
        document.getElementById('not-found-overlay').remove();
        App.renderView('stock');
        setTimeout(() => {
            App.openProductModal();
            setTimeout(() => document.getElementById('p-barcode').value = barcode, 200);
        }, 100);
    },

    openQuickStockAdd: (barcode) => {
        document.getElementById('not-found-overlay')?.remove();
        const groups = [...new Set(App.state.products.map(product => product.group).filter(Boolean))];
        const html = `
            <div id="quick-stock-overlay" style="position:fixed; inset:0; background:rgba(0,0,0,.6); z-index:31000; display:flex; align-items:center; justify-content:center; padding:12px;">
                <div style="background:white; width:100%; max-width:520px; max-height:94dvh; overflow:auto; padding:20px; border-radius:14px; box-shadow:0 8px 30px rgba(0,0,0,.3);">
                    <h2 style="margin:0 0 15px;">📦 เพิ่มสินค้าเข้าสต็อกแบบรวดเร็ว</h2>
                    <form id="quick-stock-form" style="display:flex; flex-direction:column; gap:12px;">
                        <label>บาร์โค้ด
                            <input id="qs-barcode" value="${Utils.escapeHTML(barcode)}" readonly style="width:100%; background:#f5f5f5;">
                        </label>
                        <label>หมวดหมู่ (ไม่บังคับ)
                            <input id="qs-group" list="qs-group-list" placeholder="เช่น เครื่องดื่ม" style="width:100%;">
                            <datalist id="qs-group-list">${groups.map(group => `<option value="${Utils.escapeHTML(group)}">`).join('')}</datalist>
                            <div id="qs-group-suggestions" class="category-suggestions"></div>
                        </label>
                        <label>ชื่อสินค้า
                            <input id="qs-name" required placeholder="ชื่อสินค้าและขนาด" style="width:100%;">
                        </label>
                        <div style="display:grid; grid-template-columns: 2fr 1fr; gap:10px;">
                            <label>ราคาขาย (บาท)
                                <input id="qs-price" type="number" min="0" step="0.5" required style="width:100%;">
                            </label>
                            <label>หน่วยนับ
                                <select id="qs-unit-label" onchange="App.updateQuickStockPreview()" style="width:100%; padding:9px; border:1px solid #ccc; border-radius:6px; font-size:15px;">
                                    ${['ชิ้น', 'ขวด', 'ซอง', 'กระป๋อง', 'กล่อง', 'แพ็ค', 'ฟอง', 'แก้ว', 'ถุง', 'อัน', 'โหล'].map(u => `<option value="${u}">${u}</option>`).join('')}
                                </select>
                            </label>
                        </div>
                        <div style="background:#f4f8f4; border:1px solid #c8dfc9; border-radius:10px; padding:12px;">
                            <div style="font-weight:bold; margin-bottom:10px;">จำนวนเริ่มต้น (ไม่บังคับ)</div>
                            <div style="display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:8px;">
                                <label>1 กล่องมีกี่ชิ้น
                                    <input id="qs-units-per-box" type="number" min="1" placeholder="เช่น 12" oninput="App.updateQuickStockPreview()" style="width:100%;">
                                </label>
                                <label>จำนวนกล่อง
                                    <input id="qs-boxes" type="number" min="0" placeholder="0" oninput="App.updateQuickStockPreview()" style="width:100%;">
                                </label>
                                <label>ชิ้นแยก
                                    <input id="qs-loose-units" type="number" min="0" placeholder="0" oninput="App.updateQuickStockPreview()" style="width:100%;">
                                </label>
                            </div>
                            <div id="qs-stock-preview" style="margin-top:10px; padding:10px; background:white; border-radius:8px; text-align:center; font-weight:bold; color:var(--primary-color);">รวม 0 ชิ้น</div>
                        </div>
                        <!-- Optional Wholesale in Quick Add -->
                        <div style="background:#f5faff; border:1px solid #b8daff; border-radius:10px; padding:12px;">
                            <div style="font-weight:bold; color:#0d47a1; margin-bottom:8px;">📦 ขายยกลัง / ขายยกแพ็ค (ทางเลือก)</div>
                            <div style="display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:8px;">
                                <label style="font-size:12px;">1 แพ็ค/ลัง มีกี่ชิ้น
                                    <input id="qs-wholesale-qty" type="number" min="2" placeholder="เช่น 12" style="width:100%;">
                                </label>
                                <label style="font-size:12px;">ราคาขายยกแพ็ค (บาท)
                                    <input id="qs-wholesale-price" type="number" step="0.5" placeholder="เช่น 100" style="width:100%;">
                                </label>
                            </div>
                        </div>
                        <div style="margin-top:5px;">
                            <label style="font-weight:bold; color:var(--primary-color);">รูปสินค้า (ไม่บังคับ)</label>
                            <div style="display:flex; gap:10px; align-items:center; margin-top:5px;">
                                <div id="qs-image-preview" style="width:60px; height:60px; border-radius:10px; background:#f0f7ff; border:2px dashed var(--primary-color); display:flex; align-items:center; justify-content:center; cursor:pointer; overflow:hidden; flex-shrink:0;" title="แตะเพื่อหมุน/ซูม/ปรับแต่งรูปภาพ">
                                    <span class="material-symbols-rounded" style="font-size:24px; color:var(--primary-color); opacity:0.6;">add_a_photo</span>
                                </div>
                                <div style="flex:1; display:flex; flex-direction:column; gap:6px;">
                                    <input id="qs-image-camera" type="file" accept="image/*" capture="environment" style="display:none;">
                                    <input id="qs-image-file" type="file" accept="image/*" style="display:none;">
                                    <div style="display:flex; gap:6px;">
                                        <button type="button" class="primary-btn" onclick="document.getElementById('qs-image-camera').click()" style="flex:1; display:flex; align-items:center; justify-content:center; gap:4px; height:36px; font-size:13px; padding:0 6px;">
                                            <span class="material-symbols-rounded" style="font-size:18px;">photo_camera</span> ถ่ายรูป
                                        </button>
                                        <button type="button" class="secondary-btn" onclick="document.getElementById('qs-image-file').click()" style="flex:1; display:flex; align-items:center; justify-content:center; gap:4px; height:36px; font-size:13px; padding:0 6px; background:white; border:1px solid #cbd5e1; color:#334155;">
                                            <span class="material-symbols-rounded" style="font-size:18px;">image</span> เลือกรูป
                                        </button>
                                    </div>
                                </div>
                            </div>
                        </div>
                        <div style="display:flex; gap:10px; margin-top:5px;">
                            <button type="button" class="secondary-btn" style="flex:1;" onclick="document.getElementById('quick-stock-overlay').remove()">ยกเลิก</button>
                            <button type="submit" class="primary-btn" style="flex:2;">บันทึกเข้าสต็อก</button>
                        </div>
                    </form>
                </div>
            </div>`;
        document.body.insertAdjacentHTML('beforeend', html);
        App._quickStockImage = null;
        const qsCamInput = document.getElementById('qs-image-camera');
        const qsFileInput = document.getElementById('qs-image-file');
        const qsPreview = document.getElementById('qs-image-preview');

        const handleQsImageAdjust = (base64) => {
            App.showImageAdjusterModal(base64, (cropped) => {
                App._quickStockImage = cropped;
                if (qsPreview) {
                    qsPreview.innerHTML = `<img src="${cropped}" style="width:100%;height:100%;object-fit:cover;">`;
                }
            });
        };

        if (qsPreview) {
            qsPreview.onclick = () => {
                if (App._quickStockImage) handleQsImageAdjust(App._quickStockImage);
                else if (qsCamInput) qsCamInput.click();
            };
        }

        const onQsFileSelected = async (e) => {
            if (e.target.files && e.target.files[0]) {
                try {
                    const raw = await Utils.fileToBase64(e.target.files[0]);
                    handleQsImageAdjust(raw);
                } catch (_) {}
                e.target.value = '';
            }
        };

        if (qsCamInput) qsCamInput.addEventListener('change', onQsFileSelected);
        if (qsFileInput) qsFileInput.addEventListener('change', onQsFileSelected);

        document.getElementById('quick-stock-form').addEventListener('submit', App.saveQuickStockProduct);
        App.setupCategorySuggestions('qs-group', 'qs-group-suggestions');
        document.getElementById('qs-name').focus();
        App.updateQuickStockPreview();
    },

    setupCategorySuggestions: (inputId, containerId) => {
        const input = document.getElementById(inputId);
        const container = document.getElementById(containerId);
        if (!input || !container) return;

        const render = () => {
            const query = input.value.trim().toLocaleLowerCase('th-TH');
            const groups = [...new Set(App.state.products
                .map(product => (product.group || '').trim())
                .filter(Boolean))];

            const matches = groups
                .map(group => {
                    const normalized = group.toLocaleLowerCase('th-TH');
                    let score = 3;
                    if (!query) score = 2;
                    else if (normalized === query) score = 0;
                    else if (normalized.startsWith(query)) score = 1;
                    else if (normalized.includes(query) || query.includes(normalized)) score = 2;
                    return { group, score };
                })
                .filter(item => !query || item.score < 3)
                .sort((a, b) => a.score - b.score || a.group.localeCompare(b.group, 'th'))
                .slice(0, 6);

            container.innerHTML = matches.map(item => `
                <button type="button" class="category-suggestion-chip"
                    data-group="${Utils.escapeHTML(item.group)}"
                    onclick="App.selectCategorySuggestion('${inputId}', this.dataset.group, '${containerId}')">
                    ${Utils.escapeHTML(item.group)}
                </button>
            `).join('');
            container.classList.toggle('visible', matches.length > 0);
        };

        input.addEventListener('input', render);
        input.addEventListener('focus', render);
    },

    selectCategorySuggestion: (inputId, group, containerId) => {
        const input = document.getElementById(inputId);
        if (input) input.value = group;
        document.getElementById(containerId)?.classList.remove('visible');
    },

    getQuickStockQuantity: () => {
        const unitsPerBox = Math.max(0, parseInt(document.getElementById('qs-units-per-box')?.value) || 0);
        const boxes = Math.max(0, parseInt(document.getElementById('qs-boxes')?.value) || 0);
        const looseUnits = Math.max(0, parseInt(document.getElementById('qs-loose-units')?.value) || 0);
        return { unitsPerBox, boxes, looseUnits, total: (boxes * unitsPerBox) + looseUnits };
    },

    updateQuickStockPreview: () => {
        const quantity = App.getQuickStockQuantity();
        const unitLabel = document.getElementById('qs-unit-label')?.value || 'ชิ้น';
        const preview = document.getElementById('qs-stock-preview');
        if (!preview) return;
        preview.textContent = quantity.unitsPerBox > 0
            ? `${quantity.boxes} กล่อง ${quantity.looseUnits} ${unitLabel} = รวม ${quantity.total} ${unitLabel}`
            : `รวม ${quantity.looseUnits} ${unitLabel}`;
    },

    saveQuickStockProduct: async (event) => {
        event.preventDefault();
        const barcode = document.getElementById('qs-barcode').value.trim();
        const name = document.getElementById('qs-name').value.trim();
        const price = Number(document.getElementById('qs-price').value);
        if (!barcode || !name || !Number.isFinite(price) || price <= 0) {
            await App.alert('กรุณาระบุชื่อสินค้าและราคาขายให้ถูกต้อง');
            return;
        }
        if (DB.getProductByBarcode(barcode)) {
            await App.alert('บาร์โค้ดนี้มีสินค้าอยู่แล้ว');
            return;
        }

        const quantity = App.getQuickStockQuantity();
        if (quantity.boxes > 0 && quantity.unitsPerBox < 1) {
            await App.alert('กรุณาระบุว่า 1 กล่องมีกี่ชิ้นหรือกี่ขวด');
            return;
        }
        const unitLabel = document.getElementById('qs-unit-label')?.value || 'ชิ้น';
        const wholesaleQty = parseInt(document.getElementById('qs-wholesale-qty')?.value) || 0;
        const wholesalePrice = parseFloat(document.getElementById('qs-wholesale-price')?.value) || 0;

        let image = App._quickStockImage || null;
        if (!image) {
            const imageFile = document.getElementById('qs-image')?.files[0];
            if (imageFile) {
                const rawImage = await Utils.fileToBase64(imageFile);
                image = await Utils.compressImage(rawImage, 200, 0.5);
            }
        }
        App._quickStockImage = null;

        const product = {
            id: barcode,
            barcode,
            group: document.getElementById('qs-group').value.trim(),
            name,
            price,
            stock: quantity.total,
            unitsPerBox: quantity.unitsPerBox > 1 ? quantity.unitsPerBox : (wholesaleQty > 0 ? wholesaleQty : 0),
            wholesaleQty,
            wholesalePrice,
            unitLabel,
            image,
            cost: 0,
            entryDate: new Date().toISOString().split('T')[0],
            updatedAt: Date.now()
        };
        await DB.saveProduct(product);
        App.state.products = DB.getProducts();
        document.getElementById('quick-stock-overlay')?.remove();
        App.state.stockTab = 'all';
        App.state.searchQuery = barcode;
        App.renderView('stock');
        await App.alert(`บันทึกสินค้าเรียบร้อย\n${App.formatStockBreakdown(product)}`);
    },

    // --- Manual Entry ---
    showManualEntryModal: () => {
        // Close any other open modals just in case
        App.closeModals();

        const manualHtml = `
            <div id="manual-entry-overlay" style="position:fixed; inset:0; background:rgba(0,0,0,0.5); z-index:2000; display:flex; align-items:center; justify-content:center;">
                <div style="background:white; padding:20px; border-radius:10px; width:90%; max-width:400px; box-shadow:0 4px 20px rgba(0,0,0,0.3);">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px; border-bottom:1px solid #eee; padding-bottom:10px;">
                        <h3 style="margin:0; display:flex; align-items:center; gap:5px;"><span class="material-symbols-rounded">edit_square</span> พิมพ์รายการขายเอง</h3>
                        <button class="icon-btn" onclick="document.getElementById('manual-entry-overlay').remove()">
                            <span class="material-symbols-rounded">close</span>
                        </button>
                    </div>
                    
                    <div style="margin-bottom:15px;">
                        <label style="display:block; margin-bottom:5px; font-weight:bold; color:#555;">ชื่อรายการ / สินค้า</label>
                        <input type="text" id="manual-name" placeholder="เช่น ค่าจัดส่ง, สินค้านอกระบบ" style="width:100%; padding:10px; border:1px solid #ddd; border-radius:4px; font-size:16px;">
                    </div>
                    
                    <div style="display:flex; gap:10px; margin-bottom:20px;">
                        <div style="flex:1;">
                            <label style="display:block; margin-bottom:5px; font-weight:bold; color:#555;">ราคา (บาท)</label>
                            <input type="number" id="manual-price" placeholder="0" style="width:100%; padding:10px; border:1px solid #ddd; border-radius:4px; font-size:16px;">
                        </div>
                        <div style="width:100px;">
                            <label style="display:block; margin-bottom:5px; font-weight:bold; color:#555;">จำนวน</label>
                            <input type="number" id="manual-qty" value="1" min="1" style="width:100%; padding:10px; border:1px solid #ddd; border-radius:4px; font-size:16px; text-align:center;">
                        </div>
                    </div>

                    <button class="primary-btn" style="width:100%; padding:12px; font-size:16px;" onclick="App.doManualEntry()">+ เพิ่มลงตะกร้า</button>
                </div>
            </div>
        `;
        document.body.insertAdjacentHTML('beforeend', manualHtml);

        setTimeout(() => {
            document.getElementById('manual-name').focus();

            // Allow pressing Enter to submit
            const submitOnEnter = (e) => {
                if (e.key === 'Enter') App.doManualEntry();
            };
            document.getElementById('manual-name').addEventListener('keydown', submitOnEnter);
            document.getElementById('manual-price').addEventListener('keydown', submitOnEnter);
            document.getElementById('manual-qty').addEventListener('keydown', submitOnEnter);
        }, 100);
    },

    doManualEntry: () => {
        const nameInput = document.getElementById('manual-name').value.trim();
        const priceInput = parseFloat(document.getElementById('manual-price').value);
        let qtyInput = parseInt(document.getElementById('manual-qty').value);

        if (!nameInput) {
            App.alert('กรุณาระบุชื่อรายการ');
            return;
        }
        if (isNaN(priceInput) || priceInput <= 0) {
            App.alert('กรุณาระบุราคาที่ถูกต้อง');
            return;
        }
        if (isNaN(qtyInput) || qtyInput <= 0) qtyInput = 1;

        // Generate a random temporary ID for it
        const randomId = 'M' + String(Date.now()).slice(-8);

        const newManualProduct = {
            id: randomId,
            barcode: randomId,
            name: nameInput,
            price: priceInput,
            cost: 0,
            stock: 0,
            isQuick: true, // Flag as temporary/quick
            hasBarcode: false,
            internalCode: randomId,
            entryDate: new Date().toISOString().split('T')[0],
            updatedAt: Date.now()
        };

        // Save it temporarily so it works with cart validations, 
        // AND so the user has a record if they want to merge it later
        DB.saveProduct(newManualProduct);
        App.state.products = DB.getProducts();

        // Add to cart directly and loop for qty
        const addedProduct = App.state.products.find(p => p.id === randomId);

        if (addedProduct) {
            for (let i = 0; i < qtyInput; i++) {
                App.addToCart(addedProduct, true);
            }
        }

        document.getElementById('manual-entry-overlay').remove();
    },

    // --- Product Flash Popup (Helper) ---
    showProductFlash: (product, isPack = false) => {
        // Remove existing flash if any
        const existing = document.getElementById('product-flash-popup');
        if (existing) existing.remove();

        const imageHtml = product.image
            ? `<div style="margin-bottom: 8px;"><img src="${product.image}" style="width: 80px; height: 80px; object-fit: contain; border-radius: 14px; background: #fff; padding: 4px; box-shadow: 0 4px 16px rgba(0,0,0,0.4);" alt=""></div>`
            : '';

        const popup = document.createElement('div');
        popup.id = 'product-flash-popup';
        popup.style.cssText = `
            position: fixed;
            top: 50%;
            left: 50%;
            transform: translate(-50%, -50%);
            background: rgba(0, 0, 0, 0.92);
            color: white;
            padding: 22px 26px;
            border-radius: 24px;
            z-index: 50000;
            text-align: center;
            width: min(92vw, 420px);
            box-shadow: 0 20px 50px rgba(0,0,0,0.7), 0 0 0 1px rgba(255,255,255,0.1);
            animation: fadeInOut 1.8s ease-in-out forwards;
            pointer-events: auto;
        `;

        const comp = App.calcPriceComparison(product);
        const wholesalePill = (comp && comp.hasWholesale && comp.isCheaper)
            ? `<div style="font-size: clamp(13px, 3.4vw, 16px); color: #bbf7d0; background: rgba(5,150,105,0.3); border: 1px solid #10b981; padding: 4px 12px; border-radius: 16px; display: inline-block; font-weight: bold; margin-bottom: 6px;">
                💡 ยกแพ็ค (${comp.wholesaleQty} ${comp.unitLabel}) ${Utils.formatCurrency(comp.wholesalePrice)} • ประหยัด ${Utils.formatCurrency(comp.savingTotal)}
               </div>`
            : '';

        const packQty = Number(product.wholesaleQty || product.unitsPerBox) || 1;
        const displayPrice = isPack
            ? (Number(product.wholesalePrice) > 0 ? Number(product.wholesalePrice) : Number(product.price || 0) * packQty)
            : Number(product.price || 0);
        const packBadgeHtml = isPack
            ? `<div style="font-size:14px; font-weight:800; color:#93c5fd; margin-bottom:4px;">📦 ราคายกลัง (${packQty} ${Utils.escapeHTML(product.unitLabel || 'ชิ้น')})</div>`
            : '';

        popup.innerHTML = `
            <div style="position: absolute; top: 12px; right: 12px; z-index: 10;">
                <button type="button" class="voice-price-toggle-inline" onclick="event.stopPropagation(); App.toggleVoicePriceSpeech();" title="เปิด/ปิดเสียงอ่านราคา" style="background: rgba(255,255,255,0.18); border: none; color: #fff; border-radius: 50%; width: 36px; height: 36px; display: flex; align-items: center; justify-content: center; cursor: pointer;">
                    <span class="material-symbols-rounded voice-price-icon" style="font-size: 20px;">${DB.getSettings().voicePriceSpeechEnabled !== false ? 'volume_up' : 'volume_off'}</span>
                </button>
            </div>
            ${imageHtml}
            <div style="font-size: clamp(20px, 5vw, 26px); font-weight: bold; margin-bottom: 6px; color: #fff; line-height: 1.25;">${Utils.escapeHTML(product.name)}</div>
            ${packBadgeHtml}
            <div style="font-size: clamp(64px, 17vw, 92px); font-weight: 900; color: #4caf50; margin-bottom: 8px; line-height: 1; text-shadow: 0 4px 20px rgba(76,175,80,0.5);">
                ${Utils.formatCurrency(displayPrice)}
            </div>
            ${wholesalePill}
            ${product.location ? `
                <div>
                    <div style="font-size: clamp(15px, 3.8vw, 19px); color: #ffeb3b; background: rgba(255,255,255,0.18); padding: 4px 14px; border-radius: 20px; display: inline-block; font-weight: bold;">
                        📍 ${Utils.escapeHTML(product.location)}
                    </div>
                </div>
            ` : '<div style="font-size: 13px; color: #aaa;">(ไม่ระบุจุดวาง)</div>'}
        `;

        document.body.appendChild(popup);
        App.speakPrice(displayPrice);

        // Auto remove after animation (1.8s)
        setTimeout(() => {
            if (popup.parentNode) popup.parentNode.removeChild(popup);
        }, 1800);
    },

    // --- Cart & Wholesale Logic Helpers ---
    calcItemTotal: (item) => {
        if (item.wholesaleQty > 0 && item.wholesalePrice > 0) {
            const packs = Math.floor(item.qty / item.wholesaleQty);
            const remainder = item.qty % item.wholesaleQty;
            return (packs * item.wholesalePrice) + (remainder * item.price);
        }
        return item.price * item.qty;
    },

    calcPriceComparison: (product) => {
        if (!product) return null;
        const price = Number(product.price) || 0;
        const wholesaleQty = Number(product.wholesaleQty || product.unitsPerBox) || 0;
        const wholesalePrice = Number(product.wholesalePrice) || 0;
        const unitLabel = product.unitLabel || 'ชิ้น';

        if (wholesaleQty > 1 && wholesalePrice > 0 && price > 0) {
            const retailTotal = price * wholesaleQty;
            const avgPricePerUnit = wholesalePrice / wholesaleQty;
            const savingTotal = retailTotal - wholesalePrice;
            const savingPerUnit = price - avgPricePerUnit;
            return {
                hasWholesale: true,
                wholesaleQty,
                wholesalePrice,
                unitLabel,
                price,
                retailTotal,
                avgPricePerUnit,
                savingTotal,
                savingPerUnit,
                isCheaper: savingTotal > 0
            };
        }
        return {
            hasWholesale: false,
            unitLabel,
            price,
            productId: product.id
        };
    },

    renderPriceComparisonHtml: (product) => {
        const comp = App.calcPriceComparison(product);
        if (!comp) return '';

        if (comp.hasWholesale) {
            return `
                <div class="price-comparison-box ${comp.isCheaper ? 'saving' : ''}">
                    <div class="comparison-header">
                        <span class="material-symbols-rounded">${comp.isCheaper ? 'savings' : 'inventory_2'}</span>
                        <strong>ซื้อยกแพ็ค/ลัง (${comp.wholesaleQty} ${comp.unitLabel}) ${Utils.formatCurrency(comp.wholesalePrice)}</strong>
                    </div>
                    <div class="comparison-body">
                        <span>เฉลี่ยชิ้นละ <strong>${Utils.formatCurrency(comp.avgPricePerUnit)}</strong> / ${comp.unitLabel}</span>
                        ${comp.isCheaper ? `<div class="saving-badge">🎉 ประหยัด ${Utils.formatCurrency(comp.savingTotal)} (ลดลง ${Utils.formatCurrency(comp.savingPerUnit)}/${comp.unitLabel})</div>` : ''}
                    </div>
                </div>
            `;
        } else {
            return `
                <div class="price-comparison-box none">
                    <button type="button" class="btn-add-wholesale-hint" onclick="App.openProductEditorToWholesale('${product.id}')">
                        <span class="material-symbols-rounded">add_circle</span> + ตั้งราคาขายยกแพ็ค/ลัง
                    </button>
                </div>
            `;
        }
    },

    getLineTotal: (item) => {
        return item.finalLineTotal !== undefined ? item.finalLineTotal : (item.price * item.qty);
    },

    checkWholesalePrompt: async (item) => {
        if (item.wholesaleQty > 0 && (!item.wholesalePrice || item.wholesalePrice <= 0)) {
            if (item.qty >= item.wholesaleQty) {
                if (item._askedWholesale) return;
                item._askedWholesale = true;

                const priceStr = await App.prompt(`สินค้า "${item.name}" ซื้อถึง ${item.wholesaleQty} ชิ้น (ราคาส่ง)\nกรุณาระบุราคาขายส่งต่อแพ็ค/ลัง (ถ้าไม่มีให้ปล่อยว่างหรือใส่ 0):`);
                if (priceStr) {
                    const price = parseFloat(priceStr);
                    if (price > 0) {
                        item.wholesalePrice = price;
                        const products = DB.getProducts();
                        const pIndex = products.findIndex(p => p.id === item.id);
                        if (pIndex >= 0) {
                            products[pIndex].wholesalePrice = price;
                            DB.saveProducts(products);
                            App.state.products = DB.getProducts();
                        }
                    }
                }
            }
        }
    },

    // --- Cart Logic ---
    addToCart: async (product, fromScan = false) => {
        // Removed strict stock blocks to allow Quick Sales (Native negative stock handling)
        const existingIndex = App.state.cart.findIndex(item => item.id === product.id);
        if (existingIndex > -1) {
            const existing = App.state.cart[existingIndex];
            if (!Array.isArray(existing.additions)) {
                existing.additions = [{ qty: Number(existing.qty) || 1, at: Date.now(), unit: existing.unitLabel || existing.unit || '' }];
            }
            existing.additions.push({ qty: 1, at: Date.now(), unit: existing.unitLabel || existing.unit || '' });
            existing.qty++;
            await App.checkWholesalePrompt(existing);
        } else {
            const newItem = { ...product, qty: 1, additions: [{ qty: 1, at: Date.now(), unit: product.unitLabel || product.unit || '' }] };
            if (App.state.isTCTMode && product.thaiChuaiThaiPrice > 0) {
                newItem.price = product.thaiChuaiThaiPrice;
                newItem.wholesalePrice = 0;
            }
            App.state.cart.push(newItem);
            await App.checkWholesalePrompt(newItem);
        }
        App.renderCart();

        // Auto-Popup Logic (Mobile Only)
        // If fromScan is TRUE and cart is currently CLOSED -> Open for 2 seconds
        const cartPanel = document.getElementById('right-panel');
        const isMobile = window.innerWidth <= 1024;
        const isClosed = !cartPanel.classList.contains('open');

        if (isMobile && fromScan && isClosed) {
            // The scanner has its own compact result card. Opening the full cart
            // behind it adds motion without giving the cashier useful feedback.
            if (!App.state.cameraScanner.active) App.toggleMobileCart(true, 2000);
        }
        return App.state.cart.find(item => item.id === product.id);
    },

    actionParkCart: async () => {
        try {
            if (App.state.cart.length === 0) {
                await App.alert('กรุณาเลือกสินค้าลงตะกร้าก่อนพักบิล');
                return;
            }

            let note = '';
            let timestamp = null;

            // Smart Re-park Check
            if (App.state.activeBill) {
                // Feature: Auto-save back to current table without prompting
                note = App.state.activeBill.note || '';
                timestamp = App.state.activeBill.timestamp;
            } else {
                const result = await App.prompt('ตั้งชื่อบิลพักนี้ (เช่น โต๊ะ 5, คุณสมชาย):', '');
                if (result === null) return; // User cancelled
                note = result.trim();
            }
            DB.parkCart(App.state.cart, note, timestamp, App.state.activeBill ? App.state.activeBill.id : null);

            // Clear Active State
            App.state.activeBill = null;
            App.state.cart = [];

            App.renderCart();
            App.updateParkedBadge();
            App.closeModals(); // Close any open modals
            if (App.toggleMobileCart) App.toggleMobileCart(false); // Close mobile cart drawer
            await App.alert(`พักบิลเรียบร้อย ${note ? '(' + note + ')' : ''}`);
        } catch (err) {
            await App.alert('เกิดข้อผิดพลาดในการพักบิล: ' + err.message);
            console.error(err);
        }
    },

    renderCart: () => {
        App.elements.cartItemsContainer.innerHTML = App.state.cart.map((item, index) => {
            const product = App.state.products.find(p => p.id === item.id) || item;
            const stockWarning = product.stock <= 10 ? `<div style="font-size:11px; color:#e65100; margin-top:2px; font-weight:normal;">⚠️ เหลือสต็อก ${product.stock} ชิ้น</div>` : '';
            return `
            <div class="cart-item" draggable="true" ondragstart="App.cartDragStart(event, ${index})" ondragover="App.cartDragOver(event)" ondrop="App.cartDrop(event, ${index})" ondragend="App.cartDragEnd(event)" style="flex-direction: column; align-items: stretch; gap: 8px;">
                <!-- Row 1: Drag, Name, Delete -->
                <div style="display:flex; align-items:flex-start; justify-content:space-between; width:100%;">
                    <div style="display:flex; align-items:flex-start; flex:1;">
                        <div style="cursor:grab; margin-right:5px; color:#ccc; display:flex; align-items:center; transform: translateY(2px);">
                            <span class="material-symbols-rounded" style="font-size:20px;">drag_indicator</span>
                        </div>
                        <div style="flex:1;">
                            <div style="font-weight:bold; display:flex; align-items:center; gap:5px; line-height:1.3; font-size:15px;">
                                ${Utils.escapeHTML(item.name)}
                                ${product.isQuick || item.id.startsWith('M') ? `<span class="material-symbols-rounded" style="font-size:16px; color:var(--primary-color); cursor:pointer;" onclick="App.editCartItemName(${index})" title="แก้ไขชื่อ">edit</span>` : ''}
                            </div>
                            ${stockWarning}
                        </div>
                    </div>
                    
                    <button class="icon-btn dangerous" onclick="App.removeCartItem(${index})" title="ลบรายการนี้" style="padding:4px; margin-left:5px; height:32px; width:32px; display:flex; align-items:center; justify-content:center;">
                        <span class="material-symbols-rounded" style="font-size:20px;">delete</span>
                    </button>
                </div>

                <!-- Row 2: Price, Qty, Total -->
                <div style="display:flex; align-items:center; justify-content:space-between; width:100%; padding-left:25px;">
                    <!-- Unit Price -->
                    <div style="font-size:13px; color:#666; line-height:1.2;">
                        @${Utils.formatCurrency(item.price)}
                        ${item.wholesaleQty > 0 && item.wholesalePrice > 0 ? `<div style="font-size:11px;color:var(--primary-color);">(${item.wholesaleQty}ชิ้น=${item.wholesalePrice})</div>` : ''}
                    </div>

                    <!-- Qty Controls -->
                    <div style="display:flex; align-items:center; background:#f0f0f0; border-radius:20px; padding:2px;">
                        <button class="icon-btn small" onclick="App.updateCartQty(${index}, -1)" style="width:28px; height:28px;">-</button>
                        <div onclick="App.promptQtyChange(${index})" style="width:55px; text-align:center; border:1px solid #ddd; border-radius:4px; font-weight:bold; height:28px; background:white; margin:0 2px; font-size:14px; display:flex; align-items:center; justify-content:center; cursor:pointer; user-select:none; color:var(--primary-color);" title="กดเพื่อระบุจำนวนที่เพิ่ม">${item.qty} ชิ้น</div>
                        <button class="icon-btn small" onclick="App.updateCartQty(${index}, 1)" style="width:28px; height:28px;">+</button>
                    </div>

                    <!-- Line Total -->
                    <div style="font-weight:bold; font-size:16px; color:var(--primary-color); text-align:right; min-width:60px;">
                        ${Utils.formatCurrency(App.calcItemTotal(item))}
                    </div>
                </div>
            </div>
        `}).join('');

        const total = App.state.cart.reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        App.elements.cartTotal.textContent = Utils.formatCurrency(total);
        App.updateMobileCartBadge();

        // Update Smart Table/Parked Bill UI
        const headerTitle = document.getElementById('cart-header-title');
        const parkBtn = document.getElementById('btn-park-cart');

        if (App.state.activeBill && App.state.activeBill.note) {
            if (headerTitle) headerTitle.innerHTML = `ตะกร้าสินค้า: <span style="color:var(--primary-color);">📝 ${App.state.activeBill.note}</span>`;
            if (parkBtn) parkBtn.textContent = `บันทึก (${App.state.activeBill.note})`;
        } else {
            if (headerTitle) headerTitle.textContent = 'ตะกร้าสินค้า';
            if (parkBtn) parkBtn.textContent = 'พักบิล';
        }

        // Auto-save current cart state
        DB.saveAutoCart({
            cart: App.state.cart,
            activeBill: App.state.activeBill,
            editingBillId: App.state.editingBillId,
            editingSaleDate: App.state.editingSaleDate
        });
    },

    removeCartItem: async (index) => {
        const item = App.state.cart[index];
        // Confirmation for accidental clicks is good UX
        let msg = `ต้องการลบรายการ "${item.name}" ออกจากตะกร้า?`;
        if (item.originalQty) {
            msg = `⚠️ รายการ "${item.name}" มีอยู่ในออเดอร์เดิม (${item.originalQty} ชิ้น)\nยืนยันลบทิ้งใช่หรือไม่?`;
        }
        
        if (await App.confirm(msg, item.originalQty ? 'ยืนยันลบรายการ' : undefined)) {
            App.state.cart.splice(index, 1);

            // If the cart is now empty, reset the smart parked bill tracker
            if (App.state.cart.length === 0) App.state.activeBill = null;

            App.renderCart();
        }
    },

    editCartItemName: async (index) => {
        const item = App.state.cart[index];
        const newName = await App.prompt('ระบุชื่อรายการใหม่:', item.name);
        if (newName && newName.trim() !== '') {
            item.name = newName.trim();
            // Also update the temporary product definition in the DB so receipt gets the new name
            const products = DB.getProducts();
            const pIndex = products.findIndex(p => p.id === item.id);
            if (pIndex >= 0 && (products[pIndex].isQuick || products[pIndex].id.startsWith('M'))) {
                products[pIndex].name = item.name;
                DB.saveProducts(products);
                App.state.products = DB.getProducts();
            }
            App.renderCart();
        }
    },

    // --- Drag and Drop Cart Reordering ---
    cartDragStart: (e, index) => {
        App.state.draggedCartIndex = index;
        e.target.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        // Required for Firefox
        e.dataTransfer.setData('text/plain', index);
    },

    cartDragOver: (e) => {
        e.preventDefault(); // Necessary to allow dropping
        e.dataTransfer.dropEffect = 'move';

        // Find the closest cart-item
        const item = e.target.closest('.cart-item');
        if (item) {
            item.classList.add('drag-over');
        }
    },

    cartDrop: (e, dropIndex) => {
        e.preventDefault();
        const dragIndex = App.state.draggedCartIndex;

        if (dragIndex !== undefined && dragIndex !== dropIndex) {
            // Reorder array
            const draggedItem = App.state.cart[dragIndex];
            App.state.cart.splice(dragIndex, 1);
            App.state.cart.splice(dropIndex, 0, draggedItem);

            App.renderCart();
        }

        // Cleanup visuals
        document.querySelectorAll('.cart-item').forEach(el => el.classList.remove('drag-over', 'dragging'));
        App.state.draggedCartIndex = null;
    },

    cartDragEnd: (e) => {
        document.querySelectorAll('.cart-item').forEach(el => el.classList.remove('drag-over', 'dragging'));
        App.state.draggedCartIndex = null;
    },

    promptQtyChange: async (index) => {
        const item = App.state.cart[index];
        const addStr = await App.prompt(`ระบุการเปลี่ยนแปลงสำหรับ "${item.name}"\n(เช่น ใส่ 5 เพื่อเพิ่ม 5 ชิ้น หรือ -2 เพื่อลด 2 ชิ้น):`, '');
        if (addStr === null || addStr.trim() === '') return;
        
        let change = parseInt(addStr);
        if (isNaN(change) || change === 0) return;
        
        const newQty = item.qty + change;
        
        if (newQty <= 0) {
            if (await App.confirm(`ต้องการลบ "${item.name}" ออกจากตะกร้าหรือไม่?`)) {
                App.state.cart.splice(index, 1);
                App.renderCart();
            }
        } else {
            if (item.originalQty && newQty < item.originalQty) {
                if (!await App.confirm(`⚠️ สินค้าน้อยกว่าออเดอร์เดิม (${item.originalQty} ชิ้น)\nยืนยันลดจำนวน "${item.name}" เหลือ ${newQty} ใช่หรือไม่?`, 'ยืนยันลดจำนวน')) {
                    return;
                }
            }
            
            item.qty = newQty;
            await App.checkWholesalePrompt(item);
            App.renderCart();
            
            if (change > 0 && typeof App.alert === 'function') {
                App.alert(`เพิ่ม "${item.name}" ไป ${change} ชิ้น\n➤ รวมเป็น ${newQty} ชิ้น`);
            }
        }
    },

    updateCartQty: async (index, change) => {
        const item = App.state.cart[index];
        const newQty = item.qty + change;
        
        if (newQty <= 0) {
            if (await App.confirm(`ต้องการลบ "${item.name}" ออกจากตะกร้าหรือไม่?`)) {
                App.state.cart.splice(index, 1);
                App.renderCart();
            }
        } else {
            // Warn if reducing below original ordered amount from table
            if (item.originalQty && newQty < item.originalQty) {
                if (!await App.confirm(`⚠️ สินค้าน้อยกว่าออเดอร์เดิม (${item.originalQty} ชิ้น)\nยืนยันลดจำนวน "${item.name}" เหลือ ${newQty} ใช่หรือไม่?`, 'ยืนยันลดจำนวน')) {
                    return;
                }
            }
            
            item.qty = newQty;
            await App.checkWholesalePrompt(item);
            App.renderCart();
        }
    },

    completeSale: async (isTest = false) => {
        if (App.state.isProcessingPayment) return; // Prevent double clicks
        App.state.isProcessingPayment = true;

        const total = App.state.cart.reduce((sum, item) => sum + (item.price * item.qty), 0);
        const receivedInput = document.getElementById('pay-received');
        const received = isTest ? total : parseFloat(receivedInput.value);
        // ... (rest of logic) ...

        // On Error or Success, reset flag
        // But success reloads view, so just handle error cases if any? 
        // Actually success calls renderProductGrid which doesn't reset flag.
        // Let's reset it at the end of success path.
    },

    updateMobileCartBadge: () => {
        const count = App.state.cart.reduce((sum, item) => sum + item.qty, 0);
        const total = App.state.cart.reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        const badge = document.getElementById('mobile-cart-count');
        const badgeTotal = document.getElementById('mobile-cart-total');
        const mobileCartButton = document.getElementById('btn-mobile-cart');
        mobileCartButton?.classList.toggle('has-items', count > 0);
        if (badge) badge.textContent = count;
        if (badgeTotal) {
            badgeTotal.textContent = `${Utils.formatCurrency(total)}`;
            if (count > 0) {
                badgeTotal.style.display = 'inline';
                mobileCartButton.style.borderRadius = '30px';
                mobileCartButton.style.padding = '0 18px';
            } else {
                badgeTotal.style.display = 'none';
                mobileCartButton.style.borderRadius = '50%';
                mobileCartButton.style.padding = '0';
            }
        }
    },

    setupCartActions: () => {
        document.getElementById('btn-clear-cart').addEventListener('click', async () => {
            if (App.state.activeBill?.id) {
                const confirmed = await App.confirm(
                    `ตะกร้านี้ผูกกับบิล "${App.state.activeBill.note || App.state.activeBill.id}"\n\nต้องการยกเลิกและล้างบิลนี้ออกจากโต๊ะ/รายการส่งทั้งหมดหรือไม่?`,
                    'ยกเลิกบิลที่เปิดอยู่'
                );
                if (!confirmed) return;
                App.closeBillSession(App.state.activeBill.id, 'cancelled');
            } else if (await App.confirm('ต้องการล้างตะกร้าสินค้าทั้งหมด?', 'ล้างตะกร้า')) {
                App.state.cart = [];
                DB.clearAutoCart();
                App.renderCart();
            }
        });
        document.getElementById('btn-park-cart').addEventListener('click', App.actionParkCart);
        document.getElementById('btn-parked-carts').addEventListener('click', App.showParkedCartsModal);
        document.getElementById('btn-checkout').addEventListener('click', () => {
            if (App.state.cart.length === 0) return;
            App.showPaymentModal();
        });
        
        const btnTctPrice = document.getElementById('btn-tct-price');
        if (btnTctPrice) {
            btnTctPrice.addEventListener('click', App.applyTCTPrice);
        }

        const quickBtn = document.getElementById('btn-quick-print');
        if (quickBtn) {
            quickBtn.addEventListener('click', App.quickCheckoutAndPrint);
        }

        // --- Mobile Cart Toggle ---
        // --- Mobile Cart Toggle ---
        const mobileCartBtn = document.getElementById('btn-mobile-cart');
        const mobileOverlay = document.getElementById('mobile-cart-overlay');

        if (mobileCartBtn) {
            mobileCartBtn.addEventListener('click', () => {
                // Manual open: 5 minutes timeout
                App.toggleMobileCart(true, 300000);
            });
        }

        if (mobileOverlay) {
            mobileOverlay.addEventListener('click', () => {
                App.toggleMobileCart(false);
            });
        }
    },

    closeBillSession: (billId, fulfillmentStatus = 'cancelled') => {
        if (!billId) return;
        if (fulfillmentStatus === 'completed') DB.finalizeParkedCart(billId);
        else DB.removeParkedCart(billId, { fulfillmentStatus: 'cancelled', moveToTrash: true });

        const tables = DB.getTables();
        let changed = false;
        tables.forEach(table => {
            if (String(table.billId) === String(billId)) {
                table.billId = null;
                changed = true;
            }
        });
        if (changed) DB.saveTables(tables);

        if (App.state.activeBill && String(App.state.activeBill.id) === String(billId)) {
            App.state.cart = [];
            App.state.activeBill = null;
        }
        DB.clearAutoCart();
        App.updateParkedBadge();
        App.renderCart();
    },

    applyTCTPrice: async () => {
        if (App.state.cart.length === 0) return;
        
        // Initialize state if not present
        if (App.state.isTCTMode === undefined) App.state.isTCTMode = false;
        
        App.state.isTCTMode = !App.state.isTCTMode; // Toggle mode
        
        let applied = false;
        App.state.cart.forEach(item => {
            const product = App.state.products.find(p => p.id === item.id);
            if (product) {
                if (App.state.isTCTMode && product.thaiChuaiThaiPrice > 0) {
                    item.price = product.thaiChuaiThaiPrice;
                    item.wholesalePrice = 0; // Disable wholesale pricing if TCT applies
                    applied = true;
                } else if (!App.state.isTCTMode) {
                    // Restore original prices
                    item.price = product.price;
                    item.wholesalePrice = product.wholesalePrice || 0;
                    applied = true; // Always true when reverting
                }
            }
        });
        
        const btnTctPrice = document.getElementById('btn-tct-price');
        if (btnTctPrice) {
            if (App.state.isTCTMode) {
                btnTctPrice.style.background = '#e8f0fe';
            } else {
                btnTctPrice.style.background = '';
            }
        }
        
        if (applied || !App.state.isTCTMode) {
            App.renderCart();
            if (App.state.isTCTMode) {
                await App.alert('เปิดใช้งานราคา "ไทยช่วยไทย (เป๋าตัง)" แล้ว');
            } else {
                await App.alert('กลับสู่ราคาปกติเรียบร้อยแล้ว');
            }
        } else {
            // Revert the toggle if no product has TCT price
            App.state.isTCTMode = false;
            await App.alert('ไม่มีสินค้าในตะกร้าที่ตั้งราคา "ไทยช่วยไทย" ไว้');
        }
    },

    quickCheckoutAndPrint: async () => {
        if (App.state.cart.length === 0) return;

        if (await App.confirm('ต้องการปิดบิล (รับเงินพอดี) และพิมพ์ใบเสร็จทันทีหรือไม่?')) {
            if (App.state.isProcessingPayment) return;
            App.state.isProcessingPayment = true;

            const total = App.state.cart.reduce((sum, item) => sum + App.calcItemTotal(item), 0);

            // Persist stock and sale before clearing the cart.
            const saleData = {
                billId: App.state.editingBillId || App.state.activeBill?.id || null,
                date: App.state.editingSaleDate || new Date(),
                items: App.state.cart.map(item => ({ ...item, finalLineTotal: App.calcItemTotal(item) })),
                total: total,
                received: total,
                change: 0
            };
            try {
                await DB.commitSale(saleData, App.state.cart);
            } catch (error) {
                App.state.isProcessingPayment = false;
                await App.alert('บันทึกการขายไม่สำเร็จ ตะกร้ายังไม่ถูกล้าง กรุณาลองใหม่\n' + error.message);
                return;
            }

            // A paid table/delivery bill must be removed from the active queue.
            if (App.state.activeBill?.id) App.closeBillSession(App.state.activeBill.id, 'completed');

            App.state.editingBillId = null;
            App.state.editingSaleDate = null;

            App.state.cart = [];
            App.state.activeBill = null; // Clear tracker after print
            App.updateParkedBadge();
            App.state.products = DB.getProducts();
            App.renderCart();
            App.renderProductGrid();
            App.closeModals();
            if (App.toggleMobileCart) App.toggleMobileCart(false);
            App.state.isProcessingPayment = false;

            // Trigger Print
            App.printReceipt(saleData);
        }
    },

    updateParkedBadge: () => {
        const tables = DB.getTables();
        const tableBillIds = tables.filter(t => t.billId).map(t => t.billId);
        const parkedBills = DB.getParkedCarts().filter(c => !tableBillIds.includes(c.id));
        const count = parkedBills.length;
        App.elements.parkedCount.textContent = count;
        App.elements.parkedCount.style.display = count > 0 ? 'inline-block' : 'none';
    },

    showParkedCartsModal: () => {
        App.closeModals(); // Prevent Overlap
        const rawParked = DB.getParkedCarts(); // Sorted by DB
        const tables = DB.getTables();
        const tableBillIds = tables.filter(t => t.billId).map(t => t.billId);
        const parked = rawParked.filter(c => !tableBillIds.includes(c.id));

        const trash = DB.getParkedTrash();
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('price-check-modal'); // reuse

        // Trash View Toggle
        const showTrash = App.state.showingTrash || false;
        const listToRender = showTrash ? trash : parked;
        const title = showTrash ? `ถังขยะ (${trash.length}) - ย้อนหลัง 10 รายการ` : `รายการพักบิล (${parked.length})`;

        modal.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center;">
                <h2>${title}</h2>
                <button class="secondary-btn small" onclick="App.toggleTrash()" style="${showTrash ? 'background:#ffebee; color:red; border:1px solid red;' : ''}">
                    ${showTrash ? 'กลับไปรายการปกติ' : `🗑️ ถังขยะ (${trash.length})`}
                </button>
            </div>

            ${App.state.cart.length > 0 && !showTrash ? `
            <div style="margin-top:15px; margin-bottom:10px;">
                <button class="primary-btn" style="width:100%; display:flex; justify-content:center; align-items:center; gap:10px; padding:15px;" onclick="App.actionParkCart()">
                    <span class="material-symbols-rounded">move_to_inbox</span> พักบิลรายการปัจจุบันทันที (${App.state.cart.length} รายการ)
                </button>
                <div style="text-align:center; margin-top:5px; font-size:12px; color:#666;">(กดเพื่อพักรายการในตะกร้าและเคลียร์หน้าจอ)</div>
                <hr style="margin:15px 0; border:0; border-top:1px solid #eee;">
            </div>
            ` : ''}
            
            <div style="display:flex; flex-direction:column; gap:10px; margin-top:15px; max-height:400px; overflow-y:auto;">
                ${listToRender.length === 0 ? `<p style="text-align:center; color:#888;">${showTrash ? 'ถังขยะว่างเปล่า' : 'ไม่มีรายการพักบิล'}</p>` : ''}
                ${listToRender.map(cart => {
            let deliveryLabel = '';
            let bgColor = showTrash ? '#fff5f5' : '#fff';
            let borderColor = showTrash ? '#ffcdd2' : '#eee';

            if (cart.deliveryTime) {
                const timeDiff = new Date(cart.deliveryTime) - new Date();
                const minsLeft = Math.floor(timeDiff / 60000);
                const dDate = new Date(cart.deliveryTime);
                let timeStr = `${String(dDate.getHours()).padStart(2, '0')}:${String(dDate.getMinutes()).padStart(2, '0')}`;

                const today = new Date();
                if (dDate.getDate() !== today.getDate() || dDate.getMonth() !== today.getMonth()) {
                    timeStr = `${dDate.getDate()}/${dDate.getMonth() + 1} ${timeStr}`;
                }

                let statusColor = '#e65100'; // Default Orange
                let badgeText = `รอส่ง: ${timeStr} (${minsLeft} นาที)`;

                if (minsLeft < 0) {
                    statusColor = '#c62828'; // Red
                    badgeText = `เลยกำหนดส่ง: ${timeStr} (เลยมา ${Math.abs(minsLeft)} นาที)`;
                    bgColor = '#ffebee';
                    borderColor = '#ef9a9a';
                } else if (minsLeft <= 15) {
                    statusColor = '#f57f17'; // Yellow-Orange
                    badgeText = `ใกล้ถึงเวลาส่ง: ${timeStr} (อีก ${minsLeft} นาที)`;
                    bgColor = '#fffde7';
                    borderColor = '#fff59d';
                }

                deliveryLabel = `
                            <div style="font-size:12px; font-weight:bold; color:${statusColor}; margin-top:4px; display:flex; align-items:center; gap:4px;">
                                <span class="material-symbols-rounded" style="font-size:14px;">two_wheeler</span> ${badgeText}
                            </div>
                        `;
            }

            return `
                    <div style="border:1px solid ${borderColor}; padding:10px; border-radius:8px; display:flex; justify-content:space-between; align-items:center; background:${bgColor}; mb-2">
                        <div style="flex:1;">
                            <div style="display:flex; align-items:center; gap:5px;">
                                <div style="font-weight:bold; font-size:16px; color:var(--primary-color); cursor:pointer;" onclick="App.editParkedName('${cart.id}', '${cart.note || ''}', event)" title="แก้ไขชื่อ">
                                    ${cart.note ? cart.note : '<span style="color:#ccc;">(ไม่มีชื่อ)</span>'}
                                </div>
                                ${!showTrash ? `
                                <button class="icon-btn small" onclick="App.editParkedName('${cart.id}', '${cart.note || ''}', event)" title="เปลี่ยนชื่อ">
                                    <span class="material-symbols-rounded" style="font-size:16px;">edit</span>
                                </button>
                                ` : ''}
                            </div>
                            <div style="font-size:12px; color:#888;">
                                ${cart.id} | ${new Date(cart.timestamp).toLocaleString('th-TH')} <span style="color:blue;">(${typeof Utils !== 'undefined' && Utils.timeAgo ? Utils.timeAgo(cart.timestamp) : 'เพิ่งพัก'})</span>
                            </div>
                            <div style="font-size:12px;">${cart.items.length} รายการ - ${Utils.formatCurrency(cart.items.reduce((s, i) => s + (i.price * i.qty), 0))} บาท</div>
                            ${deliveryLabel}
                        </div>
                        <div style="margin-left:10px;">
                            ${showTrash ? `
                                <button class="primary-btn" onclick="App.restoreFromTrash('${cart.id}')">กู้คืน</button>
                                <button class="icon-btn dangerous" onclick="App.deleteParkedTrash('${cart.id}')" title="ลบถาวร" style="margin-left:5px;">
                                    <span class="material-symbols-rounded">delete</span>
                                </button>
                            ` : `
                                <button class="primary-btn" style="padding:5px 10px; font-size:14px;" onclick="App.restoreParked('${cart.id}')">เรียกคืน</button>
                                <button class="icon-btn dangerous" onclick="App.deleteParked('${cart.id}')">
                                    <span class="material-symbols-rounded">delete</span>
                                </button>
                            `}
                        </div>
                    </div>
                `}).join('')}
            </div>
            ${showTrash ? `
                <div style="margin-top:10px; border-top:1px solid #eee; padding-top:10px;">
                    <button class="secondary-btn dangerous" style="width:100%;" onclick="App.clearParkedTrash()">
                        <span class="material-symbols-rounded">delete_forever</span> ล้างถังขยะทั้งหมด
                    </button>
                </div>
            ` : ''}
            <button class="secondary-btn" style="width:100%; margin-top:15px;" onclick="App.closeModals()">ปิด</button>
        `;
        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    // --- Custom Modal Helpers ---
    _ensureConfirmationModal: () => {
        const modal = document.getElementById('confirmation-modal');
        if (!modal) return null; // Should exist from HTML

        // Check if content is missing (was wiped)
        if (!document.getElementById('confirm-input') || !document.getElementById('btn-confirm-ok')) {
            console.warn('Re-injecting confirmation modal content');
            modal.innerHTML = `
                <div style="font-size: 48px; margin-bottom: 10px;" id="confirm-icon">❓</div>
                <h3 id="confirm-title" style="margin-bottom:10px; font-size: 18px;">ยืนยัน</h3>
                <p id="confirm-message" style="margin-bottom:20px; color:#555; font-size: 16px;">ข้อความ</p>
                <input type="text" id="confirm-input" class="hidden" style="width:100%; padding:10px; margin-bottom:20px; border:1px solid #ddd; border-radius:4px; font-size:16px;">
                <div style="display:flex; gap:10px; justify-content:center;">
                    <button id="btn-confirm-cancel" class="secondary-btn" style="flex:1;">ยกเลิก</button>
                    <button id="btn-confirm-ok" class="primary-btn" style="flex:1;">ตกลง</button>
                </div>
             `;
        }
        return modal;
    },

    confirm: (message, title = 'ยืนยันการทำรายการ') => {
        return new Promise((resolve) => {
            try {
                App._ensureConfirmationModal();
                const modal = document.getElementById('confirmation-modal');
                const overlay = document.getElementById('modal-overlay');

                document.getElementById('confirm-title').textContent = title;
                document.getElementById('confirm-message').textContent = message;
                document.getElementById('confirm-icon').textContent = '❓';

                const btnOk = document.getElementById('btn-confirm-ok');
                const btnCancel = document.getElementById('btn-confirm-cancel');

                const input = document.getElementById('confirm-input');
                if (input) input.classList.add('hidden'); // Ensure input is hidden

                btnCancel.style.display = 'block';
                btnOk.textContent = 'ตกลง';
                btnOk.className = 'primary-btn';

                const close = (result) => {
                    modal.classList.add('hidden');

                    // Check if any OTHER modal is still open (e.g., price-check-modal for parked list)
                    const otherModals = Array.from(document.querySelectorAll('.modal:not(#confirmation-modal)')).some(m => !m.classList.contains('hidden'));

                    if (!otherModals) {
                        overlay.classList.add('hidden');
                    }

                    resolve(result);
                };

                // Clone buttons to remove old listeners
                const newBtnOk = btnOk.cloneNode(true);
                const newBtnCancel = btnCancel.cloneNode(true);
                btnOk.parentNode.replaceChild(newBtnOk, btnOk);
                btnCancel.parentNode.replaceChild(newBtnCancel, btnCancel);

                newBtnOk.onclick = () => close(true);
                newBtnCancel.onclick = () => close(false);

                modal.classList.remove('hidden');
                overlay.classList.remove('hidden');

                // Safe focus
                setTimeout(() => {
                    try { newBtnOk.focus(); } catch (e) { /* ignore */ }
                }, 100);
            } catch (e) {
                console.error('Confirm Modal Error:', e);
                resolve(false); // Fail safe
            }
        });
    },

    alert: (message, title = 'แจ้งเตือน') => {
        return new Promise((resolve) => {
            try {
                App._ensureConfirmationModal();
                const modal = document.getElementById('confirmation-modal');
                const overlay = document.getElementById('modal-overlay');

                document.getElementById('confirm-title').textContent = title;
                document.getElementById('confirm-message').textContent = message;
                document.getElementById('confirm-icon').textContent = 'ℹ️';

                const btnOk = document.getElementById('btn-confirm-ok');
                const btnCancel = document.getElementById('btn-confirm-cancel');

                const input = document.getElementById('confirm-input');
                if (input) input.classList.add('hidden');

                btnCancel.style.display = 'none';
                btnOk.textContent = 'รับทราบ';
                btnOk.className = 'primary-btn';

                const close = () => {
                    modal.classList.add('hidden');
                    const otherModals = Array.from(document.querySelectorAll('.modal:not(#confirmation-modal)')).some(m => !m.classList.contains('hidden'));
                    if (!otherModals) {
                        overlay.classList.add('hidden');
                    }
                    resolve(true);
                };

                const newBtnOk = btnOk.cloneNode(true);
                btnOk.parentNode.replaceChild(newBtnOk, btnOk);

                newBtnOk.onclick = () => close();

                modal.classList.remove('hidden');
                overlay.classList.remove('hidden');

                setTimeout(() => {
                    try { newBtnOk.focus(); } catch (e) { /* ignore */ }
                }, 100);
            } catch (e) {
                console.error('Alert Modal Error:', e);
                resolve(true);
            }
        });
    },

    prompt: (message, defaultValue = '', title = 'กรอกข้อมูล') => {
        return new Promise((resolve) => {
            try {
                App._ensureConfirmationModal();
                const modal = document.getElementById('confirmation-modal');
                const overlay = document.getElementById('modal-overlay');

                document.getElementById('confirm-title').textContent = title;
                document.getElementById('confirm-message').textContent = message;
                document.getElementById('confirm-icon').textContent = '📝';

                const btnOk = document.getElementById('btn-confirm-ok');
                const btnCancel = document.getElementById('btn-confirm-cancel');
                btnCancel.style.display = 'block';
                btnOk.textContent = 'ตกลง';
                btnOk.className = 'primary-btn';

                // Input handling - DO NOT CLONE INPUT (Fixes mobile state issues)
                const input = document.getElementById('confirm-input');
                input.value = defaultValue;
                input.classList.remove('hidden');

                // Overlay handling helper
                const close = (result) => {
                    modal.classList.add('hidden');
                    input.classList.add('hidden');

                    // Check if any OTHER modal is still open
                    const otherModals = Array.from(document.querySelectorAll('.modal:not(#confirmation-modal)')).some(m => !m.classList.contains('hidden'));
                    if (!otherModals) {
                        overlay.classList.add('hidden');
                    }

                    resolve(result);
                };

                // Bind Events to NEW buttons (Clone buttons to clear old listeners)
                const newBtnOk = btnOk.cloneNode(true);
                const newBtnCancel = btnCancel.cloneNode(true);
                btnOk.parentNode.replaceChild(newBtnOk, btnOk);
                btnCancel.parentNode.replaceChild(newBtnCancel, btnCancel);

                newBtnOk.onclick = () => {
                    const finalValue = document.getElementById('confirm-input').value; // Read fresh from DOM
                    close(finalValue);
                };
                newBtnCancel.onclick = () => close(null);

                // Overwrite onkeydown directly (no need to clone input)
                input.onkeydown = (e) => {
                    if (e.key === 'Enter') {
                        const finalValue = document.getElementById('confirm-input').value;
                        close(finalValue);
                    }
                };

                modal.classList.remove('hidden');
                overlay.classList.remove('hidden');

                setTimeout(() => {
                    try { input.focus(); } catch (e) { /* ignore */ }
                }, 100);
            } catch (e) {
                console.error('Prompt Modal Error:', e);
                resolve(null);
            }
        });
    },

    toggleTrash: () => {
        App.state.showingTrash = !App.state.showingTrash;
        App.showParkedCartsModal();
    },
    safeReplaceCart: async (confirmMessage) => {
        if (App.state.cart.length > 0) {
            // Auto-park logic: If replacing, save current cart to parked bills
            let parkNote = 'บิลพักอัตโนมัติ (ระบบเปลี่ยนตะกร้า)';
            let parkTimestamp = Date.now();
            let parkId = null;
            let deliveryTime = null;
            let deliveryDetails = null;

            if (App.state.activeBill) {
                parkNote = App.state.activeBill.note || parkNote;
                parkTimestamp = App.state.activeBill.timestamp || parkTimestamp;
                parkId = App.state.activeBill.id;
                deliveryTime = App.state.activeBill.deliveryTime || null;
                deliveryDetails = App.state.activeBill.deliveryDetails || null;
            }

            // Check if user still wants to replace. If it's a silent replace, we can omit the prompt,
            // but for safety, we ask if a confirmMessage is provided.
            if (confirmMessage) {
                if (!await App.confirm(`${confirmMessage}\n(ตะกร้าปัจจุบันจะถูกนำไปพักไว้ใน "พักบิล" อัตโนมัติ เพื่อป้องกันข้อมูลสูญหาย)`)) {
                    return false;
                }
            }
            
            // Proceed to auto-park without user intervention
            DB.parkCart(App.state.cart, parkNote, parkTimestamp, parkId, deliveryTime, deliveryDetails);
            
            // Clear current cart so it's ready for the new data
            App.state.activeBill = null;
            App.state.cart = [];
            App.updateParkedBadge();
        }
        return true;
    },

    editParkedName: async (id, currentName, event) => {
        if (event) event.stopPropagation(); // Stop bubbling to prevent accidental clicks
        const newName = await App.prompt('แก้ไขชื่อบิล:', currentName);
        if (newName !== null) {
            DB.updateParkedNote(id, newName);
            App.showParkedCartsModal();
        }
    },

    restoreParked: async (id) => {
        if (!await App.safeReplaceCart()) return; // Silent auto-park

        // Note: retrieve logic in DB now returns the object but deletes it from DB
        // But we want to allow "re-parking" to same slot.
        const parkingData = DB.retrieveParkedCart(id);

        if (parkingData) {
            App.state.cart = parkingData.items.map(item => ({ ...item, originalQty: item.qty }));

            // Set Active Bill State for Smart Re-parking
            App.state.activeBill = {
                id: parkingData.id,
                note: parkingData.note,
                timestamp: parkingData.timestamp // Keep Original Queue Time!
            };

            App.renderCart();
            App.updateParkedBadge();
            App.closeModals();
        }
    },

    deleteParked: async (id) => {
        if (await App.confirm('ย้ายไปถังขยะ?')) {
            DB.removeParkedCart(id);
            App.showParkedCartsModal();
            App.updateParkedBadge();
        }
    },

    restoreFromTrash: (id) => {
        DB.restoreParkedFromTrash(id);
        App.showParkedCartsModal();
        App.updateParkedBadge();
    },

    deleteParkedTrash: async (id) => {
        if (await App.confirm('ต้องการลบรายการนี้ถาวรใช่หรือไม่?')) {
            DB.deleteParkedTrashItem(id);
            App.showParkedCartsModal();
        }
    },

    clearParkedTrash: async () => {
        if (await App.confirm('ต้องการล้างถังขยะทั้งหมดใช่หรือไม่?\nข้อมูลจะไม่สามารถกู้คืนได้')) {
            DB.clearParkedTrash();
            App.showParkedCartsModal();
        }
    },

    // --- Payment & Receipt ---
    // Helper to toggle mobile cart (defined here to be accessible)
    toggleMobileCart: (show) => {
        const cartPanel = document.getElementById('right-panel');
        const mobileOverlay = document.getElementById('mobile-cart-overlay');
        if (show) {
            cartPanel.classList.add('open');
            if (window.innerWidth <= 1024) mobileOverlay.style.display = 'block';
        } else {
            cartPanel.classList.remove('open');
            mobileOverlay.style.display = 'none';
        }
    },

    showPaymentSuccessEffect: ({ total = 0, received = 0, change = 0, paymentMethod = 'cash' } = {}) => {
        document.getElementById('payment-success-toast')?.remove();

        // Pleasant 2-tone success chime via Web Audio API
        try {
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (AudioCtx) {
                const ctx = new AudioCtx();
                const now = ctx.currentTime;
                [[587.33, 0, 0.11], [880, 0.11, 0.22]].forEach(([freq, delay, dur]) => {
                    const osc = ctx.createOscillator();
                    const gain = ctx.createGain();
                    osc.type = 'sine';
                    osc.frequency.setValueAtTime(freq, now + delay);
                    gain.gain.setValueAtTime(0.18, now + delay);
                    gain.gain.exponentialRampToValueAtTime(0.001, now + delay + dur);
                    osc.connect(gain);
                    gain.connect(ctx.destination);
                    osc.start(now + delay);
                    osc.stop(now + delay + dur + 0.02);
                });
                setTimeout(() => { try { ctx.close(); } catch (_) {} }, 500);
            }
        } catch (_) {}

        const methodLabel = paymentMethod === 'transfer' || paymentMethod === 'qr'
            ? 'โอน / สแกน QR'
            : (paymentMethod === 'cash' ? 'เงินสด' : paymentMethod);
        const hasChange = Number(change) > 0;

        const el = document.createElement('div');
        el.id = 'payment-success-toast';
        el.className = 'pay-success-backdrop';
        el.innerHTML = `
            <div class="pay-success-card">
                <div class="pay-success-icon">
                    <span class="material-symbols-rounded">check</span>
                </div>
                <div class="pay-success-title">ชำระเงินสำเร็จ!</div>
                <div class="pay-success-method">${Utils.escapeHTML(methodLabel)}</div>
                <div class="pay-success-total">${Utils.formatCurrency(total)}</div>
                ${hasChange ? `
                    <div class="pay-success-change">
                        <span>เงินทอน</span>
                        <strong>${Utils.formatCurrency(change)}</strong>
                    </div>
                ` : ''}
                <div class="pay-success-hint">แตะเพื่อปิด</div>
            </div>
        `;
        const dismiss = () => {
            if (!el.parentNode) return;
            el.classList.add('closing');
            setTimeout(() => el.remove(), 180);
        };
        el.addEventListener('click', dismiss);
        document.body.appendChild(el);
        setTimeout(dismiss, hasChange ? 2500 : 1600);
    },

    showPaymentModal: () => {
        App.closeModals(); // Prevent Overlap
        // Hide Mobile Cart for better view
        App.toggleMobileCart(false);

        const total = parseFloat(App.elements.cartTotal.textContent.replace(/,/g, ''));
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('payment-modal');
        const prefs = DB.getPaymentPrefs(); // Load saved preferences

        modal.className = 'modal';
        modal.style.maxWidth = '400px';
        modal.style.padding = '12px 14px';

        modal.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:2px;">
                <h2 style="margin:0; font-size:17px; color:#444;">สรุปยอดชำระ</h2>
                <button type="button" onclick="App.cancelPayment()" style="background:transparent; border:none; color:#888; cursor:pointer; padding:2px;">
                    <span class="material-symbols-rounded" style="font-size:24px;">close</span>
                </button>
            </div>
            <div style="text-align:center; font-size:clamp(30px, 7.5vw, 40px); font-weight:900; color:var(--primary-color); margin:2px 0 6px; line-height:1;">
                ${Utils.formatCurrency(total)}
            </div>
            <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
                <label for="pay-method" style="font-weight:bold; font-size:14px; white-space:nowrap; color:#444;">วิธีชำระ:</label>
                <select id="pay-method" style="flex:1; padding:5px 8px; font-size:15px; border:1px solid #ccc; border-radius:8px;">
                    <option value="cash">เงินสด</option>
                    <option value="bank_qr">สแกน QR ธนาคาร</option>
                    <option value="government_scheme">สิทธิ์โครงการรัฐ/คนละครึ่ง</option>
                    <option value="mixed">ชำระหลายทาง</option>
                </select>
            </div>
            <div style="display:flex; flex-direction:column; align-items:center; width:100%;">
                <input type="text" id="pay-input" style="font-size:24px; padding:6px 10px; width:100%; text-align:center; margin-bottom:6px; border:2px solid var(--primary-color); border-radius:8px; font-weight:bold; height:42px;" placeholder="0.00" readonly>
                
                <!-- Quick Amounts -->
                <div style="display:grid; grid-template-columns:repeat(4, 1fr); gap:6px; width:100%; margin-bottom:6px;">
                    <button class="secondary-btn" style="padding:6px 2px; font-size:14px; font-weight:bold; border-radius:8px;" onclick="App.setPayAmount(${Math.ceil(total)})">พอดี</button>
                    <button class="secondary-btn" style="padding:6px 2px; font-size:14px; font-weight:bold; border-radius:8px;" onclick="App.setPayAmount(100)">100</button>
                    <button class="secondary-btn" style="padding:6px 2px; font-size:14px; font-weight:bold; border-radius:8px;" onclick="App.setPayAmount(500)">500</button>
                    <button class="secondary-btn" style="padding:6px 2px; font-size:14px; font-weight:bold; border-radius:8px;" onclick="App.setPayAmount(1000)">1000</button>
                </div>

                <!-- Numpad -->
                <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:6px; width:100%; max-width:320px;">
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('7')">7</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('8')">8</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('9')">9</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('4')">4</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('5')">5</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('6')">6</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('1')">1</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('2')">2</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('3')">3</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px; color:red;" onclick="App.appendPayKey('C')">C</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('0')">0</button>
                    <button class="numpad-btn" style="padding:6px 0; font-size:19px;" onclick="App.appendPayKey('.')">.</button>
                </div>
            </div>

            <div style="margin-top:6px; text-align:center; font-size:18px; font-weight:bold;" id="change-display">
                เงินทอน: -
            </div>

            <!-- Collapsible Print Options (Default: Collapsed/Hidden) -->
            <div style="margin-top:4px; text-align:center;">
                <button type="button" id="btn-toggle-print-opts" style="background:transparent; border:none; color:#666; font-size:13px; cursor:pointer; display:inline-flex; align-items:center; gap:4px; padding:3px 8px; border-radius:6px;">
                    <span class="material-symbols-rounded" style="font-size:17px; color:#1976d2;">receipt_long</span>
                    <span>ตัวเลือกใบเสร็จ</span>
                    <span id="print-opts-chevron" class="material-symbols-rounded" style="font-size:17px; transition:transform 0.2s;">expand_more</span>
                </button>
                <div id="print-opts-container" style="display:none; flex-wrap:wrap; gap:6px 12px; margin-top:4px; justify-content:center; background:#f9f9f9; padding:6px 10px; border-radius:8px; border:1px solid #eee;">
                    <label style="display:flex; align-items:center; gap:5px; cursor:pointer;" title="พิมพ์โลโก้">
                        <input type="checkbox" id="pay-print-logo" ${prefs.printLogo ? 'checked' : ''}>
                        <span style="font-size:13px;">Logo</span>
                    </label>
                    <label style="display:flex; align-items:center; gap:5px; cursor:pointer;" title="พิมพ์ชื่อร้าน">
                        <input type="checkbox" id="pay-print-name" ${prefs.printName ? 'checked' : ''}>
                        <span style="font-size:13px;">ชื่อร้าน</span>
                    </label>
                    <label style="display:flex; align-items:center; gap:5px; cursor:pointer;" title="พิมพ์ที่อยู่/เบอร์โทร">
                        <input type="checkbox" id="pay-print-contact" ${prefs.printContact ? 'checked' : ''}>
                        <span style="font-size:13px;">ที่อยู่/โทร</span>
                    </label>
                    <label style="display:flex; align-items:center; gap:5px; cursor:pointer;" title="พิมพ์ QR Code">
                        <input type="checkbox" id="pay-print-qr" ${prefs.printQr ? 'checked' : ''}>
                        <span style="font-size:13px;">QR Code</span>
                    </label>
                </div>
            </div>

            <div style="display:flex; gap:8px; margin-top:8px;">
                <button class="secondary-btn" style="flex:1; background:#f0f0f0; border:1px solid #ccc; color:#333; min-height:44px; font-size:15px; font-weight:bold; border-radius:8px;" onclick="App.cancelPayment()">กลับไปแก้ไข</button>
                <button class="primary-btn" style="flex:2; min-height:44px; font-size:16px; font-weight:bold; border-radius:8px;" id="btn-confirm-pay" disabled>ยืนยันการรับเงิน</button>
            </div>
        `;

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');

        // Toggle collapsible receipt options
        const toggleBtn = document.getElementById('btn-toggle-print-opts');
        const optsContainer = document.getElementById('print-opts-container');
        const chevron = document.getElementById('print-opts-chevron');
        if (toggleBtn && optsContainer) {
            toggleBtn.addEventListener('click', () => {
                const isHidden = optsContainer.style.display === 'none';
                optsContainer.style.display = isHidden ? 'flex' : 'none';
                if (chevron) chevron.style.transform = isHidden ? 'rotate(180deg)' : 'rotate(0deg)';
            });
        }

        // New helper methods for keypad (attached to App for inline onclicks)
        App.currentPayInput = '';

        App.cancelPayment = () => {
            App.closeModals();
            // Re-open mobile cart to allow editing
            if (App.toggleMobileCart) App.toggleMobileCart(true);
        };

        App.setPayAmount = (amount) => {
            App.currentPayInput = amount.toString();
            updateDisplay();
        };

        App.appendPayKey = (key) => {
            if (key === 'C') {
                App.currentPayInput = '';
            } else if (key === '.') {
                if (!App.currentPayInput.includes('.')) {
                    App.currentPayInput += key;
                }
            } else {
                App.currentPayInput += key;
            }
            updateDisplay();
        };

        const input = document.getElementById('pay-input');
        const confirmBtn = document.getElementById('btn-confirm-pay');
        const changeDisp = document.getElementById('change-display');

        const updateDisplay = () => {
            input.value = App.currentPayInput;
            const received = parseFloat(App.currentPayInput);

            if (!isNaN(received) && received >= total) {
                const change = received - total;
                changeDisp.innerHTML = `เงินทอน: <span style="color:var(--primary-color); font-weight:bold;">${Utils.formatCurrency(change)}</span>`;
                confirmBtn.disabled = false;
            } else {
                changeDisp.innerHTML = 'เงินทอน: -';
                confirmBtn.disabled = true;
            }
        };

        // Focus & Highlight Input (Visual only since read-only)
        setTimeout(() => {
            input.style.borderColor = 'var(--secondary-color)';
            input.style.boxShadow = '0 0 0 4px rgba(76, 175, 80, 0.2)'; // Green glow
        }, 100);



        const completeSale = async (shouldPrint) => {
            const received = parseFloat(App.currentPayInput);
            const change = received - total;

            // --- Persist Print Preferences before closing ---
            DB.savePaymentPrefs({
                printLogo: document.getElementById('pay-print-logo').checked,
                printName: document.getElementById('pay-print-name').checked,
                printContact: document.getElementById('pay-print-contact').checked,
                printQr: document.getElementById('pay-print-qr').checked
            });

            try {
                await DB.commitSale({
                billId: App.state.editingBillId || App.state.activeBill?.id || null, // Preserve active table/delivery ID
                date: App.state.editingSaleDate || new Date(), // Preserve Date if editing
                items: App.state.cart.map(item => ({ ...item, finalLineTotal: App.calcItemTotal(item) })),
                total: total,
                received: received,
                change: change,
                paymentMethod: document.getElementById('pay-method').value,
                paymentStatus: 'paid',
                orderType: App.state.activeBill?.deliveryTime ? 'delivery' : (App.state.activeBill ? 'table' : 'walk_in'),
                tableId: App.state.activeBill?.tableId || null,
                tableName: App.state.activeBill?.tableName || null,
                note: App.state.activeBill?.note || '',
                customerId: App.state.activeBill?.customerId || null,
                customerSnapshot: App.state.activeBill ? { name: App.state.activeBill.note || '', phone: App.state.activeBill.customerPhone || '' } : null
                }, App.state.cart);
            } catch (error) {
                App.state.isProcessingPayment = false;
                await App.alert('บันทึกการขายไม่สำเร็จ ตะกร้ายังไม่ถูกล้าง กรุณาลองใหม่\n' + error.message);
                return;
            }

            // Paid table/delivery bills must disappear from the active queue and free the table (except partial split bills).
            if (App.state.activeBill?.id && !App.state.activeBill?.isSplitPartial) App.closeBillSession(App.state.activeBill.id, 'completed');

            // Clear Edit State
            App.state.editingBillId = null;
            App.state.editingSaleDate = null;

            App.state.cart = [];
            App.state.activeBill = null;
            DB.clearAutoCart();
            // Refresh Global State
            App.state.products = DB.getProducts();
            App.renderCart();
            App.renderProductGrid(); // Refresh Grid to show new stock
            App.closeModals();
            App.toggleMobileCart(false); // Ensure cart is closed after success
            App.state.isProcessingPayment = false; // Reset flag
            App.showPaymentSuccessEffect({
                total,
                received,
                change,
                paymentMethod: document.getElementById('pay-method')?.value || 'cash'
            });
        };

        document.getElementById('btn-confirm-pay').addEventListener('click', () => completeSale(false));
    },

    printReceiptFromHistory: (index) => {
        // 1. Close Modals first to ensure the UI is clean
        App.closeModals();

        // 2. Add small delay to allow modal transition to finish (optional but safe)
        setTimeout(() => {
            const sale = DB.getSales().sort((a, b) => new Date(b.date) - new Date(a.date))[index];
            App.printReceipt(sale);
        }, 100);
    },

    printReceipt: (sale) => {
        const area = document.getElementById('receipt-print-area');
        const settings = DB.getSettings();
        const prefs = DB.getPaymentPrefs(); // Load saved preferences

        // Grab Toggle States from Modal (if available, else default to saved prefs)
        const optsLogo = document.getElementById('pay-print-logo');
        const optsName = document.getElementById('pay-print-name');
        const optsContact = document.getElementById('pay-print-contact');
        const optsQr = document.getElementById('pay-print-qr');

        // Use Modal state if present, otherwise fall back to persisted prefs
        const showLogo = optsLogo ? optsLogo.checked : prefs.printLogo;
        const showName = optsName ? optsName.checked : prefs.printName;
        const showContact = optsContact ? optsContact.checked : prefs.printContact;
        const showQr = optsQr ? optsQr.checked : prefs.printQr;

        const storeName = settings.storeName;
        const received = sale.received || sale.total;
        const change = sale.change || 0;

        const receiptHtml = `
            ${showLogo && settings.logo ? `<div class="receipt-logo"><img src="${settings.logo}"></div>` : ''}
            
            <div class="receipt-header">
                ${showName ? `<h2>${storeName}</h2>` : ''}
                ${showContact && settings.address ? `<div style="font-size:14px; margin-bottom:2px;">${settings.address}</div>` : ''}
                ${showContact && settings.phone ? `<div>Tel: ${settings.phone}</div>` : ''}
                
                <div style="margin-top:5px; font-size:14px;">
                Bill ID: ${sale.billId}<br>
                    Date: ${new Date(sale.date).toLocaleString('th-TH')}
                </div>
            </div>
            <div class="receipt-divider"></div>
            <div style="display:flex; flex-direction:column; gap:8px;">
            ${sale.items.map(item => `
                <div class="receipt-item" style="display:block; margin-bottom:0;">
                    <div style="font-weight:bold; text-align:left; width:100%; line-height:1.2; word-break:break-word;">
                        ${Utils.escapeHTML(item.name)}
                    </div>
                    <div style="display:flex; justify-content:space-between; font-weight:normal; font-size:16px;">
                        <span>${item.qty} x ${Utils.formatCurrency(item.price)}</span>
                        <span style="font-weight:bold;">${Utils.formatCurrency(App.getLineTotal(item))}</span>
                    </div>
                </div>
            `).join('')}
            </div>
            <div class="receipt-divider"></div>
            <div class="receipt-total">
                <span>ยอดรวมสุทธิ</span>
                <span>${Utils.formatCurrency(sale.total)}</span>
            </div>
            <div style="margin-top:5px; font-size:16px;">
                <div style="display:flex; justify-content:space-between;">
                    <span>รับเงิน</span>
                    <span>${Utils.formatCurrency(received)}</span>
                </div>
                ${change > 0 ? `
                <div style="display:flex; justify-content:space-between;">
                    <span>เงินทอน</span>
                    <span>${Utils.formatCurrency(change)}</span>
                </div>
                ` : ''}
                ${received === sale.total ? `
                <div style="text-align:center; font-size:14px; color:gray; margin-top:2px;">(รับเงินพอดี)</div>
                ` : ''}
            </div>
            
            ${showQr && settings.qrCode ? `
                <div class="receipt-qr">
                    <img src="${settings.qrCode}">
                    <div style="font-size:12px; margin-top:2px;">Scan to Pay</div>
                </div>
            ` : ''}

            <div class="receipt-footer">
                <br>
                <p>ขอบคุณที่อุดหนุน</p>
                <!-- Feed for Cutter / Tearing -->
                ${Array(settings.printerFeedLines || 5).fill('<div style="color: white !important; font-size: 14px; user-select: none;">.</div>').join('')}
            </div>
        `;
        area.innerHTML = receiptHtml;

        // Add class to body to toggle visibility via CSS
        document.body.classList.add('is-printing');

        // --- Aggressive Hide (Nuclear Option) ---
        // Force hide elements via inline styles to bypass potential CSS specificity issues
        const uiElements = document.querySelectorAll('#app, #sidebar, #mobile-bottom-nav, #btn-mobile-cart, .modal, #modal-overlay, #mobile-cart-overlay, #app-version-display');
        const originalDisplays = new Map();

        uiElements.forEach(el => {
            originalDisplays.set(el, el.style.display);
            el.style.setProperty('display', 'none', 'important');
        });

        // Wait for images to render (base64 is fast, but just in case)
        setTimeout(() => {
            window.print();
            // Cleanup after print dialog closes (or 1s delay)
            setTimeout(() => {
                area.innerHTML = '';
                document.body.classList.remove('is-printing');

                // Restore Styles
                uiElements.forEach(el => {
                    el.style.display = originalDisplays.get(el);
                });
            }, 5000); // 5s is usually enough for dialog interaction
        }, 500); // Added delay before printing    }, 50);
    },


    // --- Tables / Dine-in & Delivery View ---
    formatDurationText: (startMs, endMs = Date.now()) => {
        const s = Number(startMs) || 0;
        const e = Number(endMs) || Date.now();
        if (!s || e <= s) return 'เพิ่งเริ่ม';
        const totalMins = Math.max(1, Math.round((e - s) / 60000));
        const hrs = Math.floor(totalMins / 60);
        const mins = totalMins % 60;
        if (hrs > 0) {
            return mins > 0 ? `${hrs} ชม. ${mins} น.` : `${hrs} ชม.`;
        }
        return `${mins} นาที`;
    },

    renderTablesView: (container) => {
        const tables = DB.getTables();
        const parkedBills = DB.getParkedCarts();

        // Filter out delivery bills to show separately
        const deliveryBills = parkedBills.filter(b => b.deliveryTime);
        const occupiedTables = tables.filter(t => t.billId && parkedBills.some(b => b.id === t.billId));
        const grandOpenTotal = occupiedTables.reduce((sum, t) => {
            const b = parkedBills.find(x => x.id === t.billId);
            return sum + (b ? (b.items || []).reduce((s, i) => s + App.calcItemTotal(i), 0) : 0);
        }, 0);

        container.innerHTML = `
            <div class="tables-top-header">
                <div>
                    <h2 style="margin:0; font-size:20px; font-weight:900; color:#0f172a;">🍽️ จัดการโต๊ะ</h2>
                    <div class="tables-summary-pills">
                        <span class="tables-pill open">เปิดอยู่ ${occupiedTables.length}/${tables.length} โต๊ะ</span>
                        <span class="tables-pill total">ยอดรวม ${Utils.formatCurrency(grandOpenTotal)}</span>
                    </div>
                </div>
                <div style="display:flex; flex-wrap:wrap; gap:6px;">
                    <button class="primary-btn" onclick="App.openTableDeliveryHistoryModal('all', 'all')" style="display:flex; align-items:center; gap:4px; padding:7px 11px; font-size:12.5px; background:#0f172a;">
                        <span class="material-symbols-rounded" style="font-size:17px;">history</span> ประวัติย้อนหลัง
                    </button>
                    <button class="secondary-btn" onclick="App.renderView('customers')" style="display:flex; align-items:center; gap:4px; padding:7px 10px; font-size:12.5px;">
                        <span class="material-symbols-rounded" style="font-size:17px;">contacts</span> ลูกค้า
                    </button>
                </div>
            </div>
            
            <div class="tables-grid">
                ${tables.map(table => {
            const activeBill = table.billId ? parkedBills.find(b => b.id === table.billId) : null;
            const isOccupied = !!activeBill;
            const noteText = isOccupied ? String(activeBill.note || '').trim() : '';
            const hasDistinctNote = isOccupied && noteText && noteText !== table.name;
            const itemCount = isOccupied ? (activeBill.items || []).length : 0;
            const totalPieces = isOccupied ? (activeBill.items || []).reduce((s, i) => s + (Number(i.qty) || 0), 0) : 0;
            const billTotal = isOccupied ? (activeBill.items || []).reduce((s, i) => s + App.calcItemTotal(i), 0) : 0;
            const miniTallyPreview = isOccupied && (activeBill.items || []).length > 0
                ? activeBill.items.slice(0, 3).map(it => `${Utils.escapeHTML(it.name)} ×${it.qty}`).join(' • ')
                : '';
            const openedTimeStr = isOccupied && activeBill.timestamp
                ? new Date(activeBill.timestamp).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
                : '';

            if (!isOccupied) {
                return `
                    <div class="table-card table-card-v2 empty" onclick="App.handleTableClick(${table.id})">
                        ${table.id > 4 ? `
                            <button class="icon-btn dangerous small" style="position:absolute; top:6px; right:6px; padding:2px;" onclick="event.stopPropagation(); App.removeTable(${table.id}, '${table.name}')" title="ลบโต๊ะ">
                                <span class="material-symbols-rounded" style="font-size:16px;">close</span>
                            </button>
                        ` : ''}
                        <div class="tc-empty-icon">
                            <span class="material-symbols-rounded">table_restaurant</span>
                        </div>
                        <div class="tc-name">${Utils.escapeHTML(table.name)}</div>
                        <div class="tc-empty-badge">ว่าง • แตะเปิดโต๊ะ</div>
                    </div>
                `;
            }

            return `
                <div class="table-card table-card-v2 occupied" onclick="App.handleTableClick(${table.id})">
                    <div class="tc-occ-header">
                        <div class="tc-occ-title">
                            <span class="tc-dot"></span>
                            <span>${Utils.escapeHTML(table.name)}</span>
                        </div>
                        <button type="button" class="tc-edit-btn" onclick="event.stopPropagation(); App.editTableName(${table.id}, '${Utils.escapeHTML(activeBill.note || '')}')" title="เปลี่ยนชื่อลูกค้า/โต๊ะ">
                            <span class="material-symbols-rounded" style="font-size:15px;">edit</span>
                        </button>
                    </div>
                    <div class="tc-occ-body">
                        ${hasDistinctNote ? `<div class="tc-customer-name">👤 ${Utils.escapeHTML(noteText)}</div>` : ''}
                        <div class="tc-total-amount">${Utils.formatCurrency(billTotal)}</div>
                        <div class="tc-meta-row">
                            <span class="tc-count-chip">${itemCount} รายการ (${totalPieces})</span>
                            <span class="tc-time-chip">🕒 ${openedTimeStr}</span>
                        </div>
                        <div class="tc-preview-box">${miniTallyPreview || 'ยังไม่ได้จดรายการ'}</div>
                    </div>
                </div>
            `;
        }).join('')}
                <!-- Add New Table Button inside the grid -->
                <div class="table-card table-card-v2 add-new" onclick="App.addNewTable()">
                    <span class="material-symbols-rounded" style="font-size:32px; color:#94a3b8; margin-bottom:4px;">add_circle</span>
                    <span style="color:#64748b; font-weight:800; font-size:13.5px;">เพิ่มโต๊ะใหม่</span>
                </div>
            </div>

            <!-- Delivery Section -->
            <div style="margin-top: 30px;">
                <div style="display:flex; flex-wrap:wrap; justify-content:space-between; align-items:center; gap:10px; margin-bottom:15px;">
                    <h3 style="margin:0; display:flex; align-items:center; gap:5px; color:#e65100;">
                        <span class="material-symbols-rounded">two_wheeler</span> ออเดอร์ส่ง / นัดรับ (${deliveryBills.length})
                    </h3>
                    <div style="display:flex; gap:8px; flex-wrap:wrap;">
                        <button class="secondary-btn" onclick="App.openTableDeliveryHistoryModal('delivery', 'all')" style="display:flex; align-items:center; gap:4px; padding:8px 12px; font-size:13px;">
                            <span class="material-symbols-rounded" style="font-size:18px;">history</span> ประวัติส่ง
                        </button>
                        <button class="primary-btn" onclick="App.openNewDeliveryModal()" style="display:flex; align-items:center; gap:5px; padding:8px 15px; background:#ea580c;">
                            <span class="material-symbols-rounded">two_wheeler</span> + ออเดอร์ส่ง/ล่วงหน้า
                        </button>
                    </div>
                </div>
                ${deliveryBills.length === 0 ? '<div style="text-align:center; padding:20px; color:#999; border:1px dashed #ddd; border-radius:8px;">ไม่มีออเดอร์จัดส่งในขณะนี้ — กดปุ่ม "+ ออเดอร์ส่ง/ล่วงหน้า" เพื่อเปิดกระดานจดออเดอร์ส่งได้เลย</div>' : ''}
                <div style="display:flex; flex-direction:column; gap:10px;">
                    ${deliveryBills.map(bill => {
            const timeDiff = new Date(bill.deliveryTime) - new Date();
            const minsLeft = Math.floor(timeDiff / 60000);
            const isDispatched = Boolean(bill.dispatchedAt);

            let statusColor = '#1e293b';
            let statusBg = '#fff';
            let statusBorder = '#e2e8f0';
            let urgencyIcon = 'schedule';

            if (isDispatched) {
                statusColor = '#065f46';
                statusBg = '#ecfdf5';
                statusBorder = '#6ee7b7';
                urgencyIcon = 'two_wheeler';
            } else if (minsLeft < 0) {
                statusColor = '#991b1b';
                statusBg = '#fef2f2';
                statusBorder = '#fca5a5';
                urgencyIcon = 'error';
            } else if (minsLeft <= 15) {
                statusColor = '#92400e';
                statusBg = '#fffbeb';
                statusBorder = '#fde68a';
                urgencyIcon = 'warning';
            }

            const dDate = new Date(bill.deliveryTime);
            let timeStr = `${String(dDate.getHours()).padStart(2, '0')}:${String(dDate.getMinutes()).padStart(2, '0')}`;

            const today = new Date();
            if (dDate.getDate() !== today.getDate() || dDate.getMonth() !== today.getMonth()) {
                timeStr = `${dDate.getDate()}/${dDate.getMonth() + 1} ${timeStr}`;
            }

            const orderTimeStr = new Date(bill.timestamp || Date.now()).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
            const dispatchTimeStr = bill.dispatchedAt
                ? new Date(bill.dispatchedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
                : '';

            const billTotal = (bill.items || []).reduce((s, i) => s + App.calcItemTotal(i), 0);
            const tallyPreview = (bill.items || []).length > 0
                ? bill.items.slice(0, 4).map(it => `${Utils.escapeHTML(it.name)} (${App.formatTableTallyExpression(it)})`).join(' • ')
                : 'ยังไม่ได้จดรายการสินค้า (แตะเพื่อจด)';

            return `
                <div class="table-card" onclick="App.openDeliveryBillPad('${bill.id}')" style="flex-direction:row; justify-content:space-between; padding:14px 16px; border-color:${statusBorder}; background:${statusBg}; text-align:left; flex-wrap:wrap; gap:12px; cursor:pointer;">
                    <div style="flex:1; min-width:220px;">
                        <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:4px;">
                            <span style="font-weight:900; font-size:18px; color:${statusColor};">
                                🛵 ${Utils.escapeHTML(bill.note || 'ออเดอร์ส่ง (ยังไม่ระบุชื่อ)')}
                            </span>
                            ${isDispatched
                                ? `<span style="background:#059669; color:#fff; font-size:11.5px; font-weight:800; padding:2px 8px; border-radius:99px;">🚀 ออกส่งแล้ว ${dispatchTimeStr} น.</span>`
                                : `<span style="background:#ffedd5; color:#c2410c; font-size:11.5px; font-weight:800; padding:2px 8px; border-radius:99px;">⏳ รอจัดส่ง</span>`
                            }
                        </div>

                        <div style="display:flex; flex-wrap:wrap; gap:8px; font-size:12px; color:#475569; margin-bottom:6px;">
                            <span>📝 สั่งเมื่อ: <strong>${orderTimeStr} น.</strong></span>
                            <span>• ⏰ นัดส่ง: <strong>${timeStr} น.</strong></span>
                            ${isDispatched ? `<span>• 🛵 ออกส่ง: <strong style="color:#059669;">${dispatchTimeStr} น.</strong></span>` : ''}
                        </div>

                        <div style="font-size:12.5px; color:#5c4b37; background:#fffdf5; border:1px dashed #d4c5a9; border-radius:8px; padding:5px 8px; margin-bottom:6px;">
                            📝 ${tallyPreview}
                        </div>

                        <div style="font-size:15px; font-weight:800; color:#b45309; margin-bottom:4px;">
                            ${(bill.items || []).length} รายการ — ยอดรวม ${Utils.formatCurrency(billTotal)}
                        </div>

                        ${bill.deliveryDetails && bill.deliveryDetails.address ? `<div style="font-size:13px; color:#334155; margin-bottom:4px; white-space:pre-wrap;"><span class="material-symbols-rounded" style="font-size:15px; vertical-align:middle; color:#ea580c;">location_on</span> ${Utils.escapeHTML(bill.deliveryDetails.address)}</div>` : ''}
                        ${(bill.deliveryDetails && bill.deliveryDetails.map) || (bill.deliveryDetails && bill.deliveryDetails.image) ? `
                        <div style="display:flex; gap:6px; margin-top:6px;">
                            ${bill.deliveryDetails && bill.deliveryDetails.map ? `<button class="secondary-btn" style="padding:4px 8px; font-size:12px; display:flex; align-items:center; gap:3px;" onclick="event.stopPropagation(); window.open('${Utils.escapeHTML(bill.deliveryDetails.map)}', '_blank')"><span class="material-symbols-rounded" style="font-size:14px;">map</span> แผนที่</button>` : ''}
                            ${bill.deliveryDetails && bill.deliveryDetails.image ? `<button class="secondary-btn" style="padding:4px 8px; font-size:12px; display:flex; align-items:center; gap:3px;" onclick="event.stopPropagation(); App.showDeliveryImage('${bill.id}')"><span class="material-symbols-rounded" style="font-size:14px;">image</span> รูปสถานที่</button>` : ''}
                        </div>` : ''}
                    </div>
                    <div style="display:flex; flex-direction:column; align-items:flex-end; justify-content:space-between; gap:8px;">
                        <div style="display:flex; align-items:center; gap:5px; font-weight:900; color:${statusColor}; font-size:17px;">
                            <span class="material-symbols-rounded" style="font-size:20px;">${urgencyIcon}</span> นัด ${timeStr}
                        </div>
                        <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end;" onclick="event.stopPropagation()">
                            <button class="primary-btn" style="padding:6px 11px; font-size:12.5px; display:flex; align-items:center; gap:4px; background:${isDispatched ? '#059669' : '#f59e0b'}; color:${isDispatched ? '#fff' : '#0f172a'};" onclick="App.toggleDeliveryDispatched('${bill.id}')" title="บันทึกเวลาออกส่ง">
                                <span class="material-symbols-rounded" style="font-size:17px;">two_wheeler</span>
                                ${isDispatched ? `ออกส่ง ${dispatchTimeStr}` : 'กดออกส่ง'}
                            </button>
                            <button class="primary-btn" style="padding:6px 12px; font-size:12.5px; display:flex; align-items:center; gap:4px; background:#0f172a;" onclick="App.openDeliveryBillPad('${bill.id}')">
                                <span class="material-symbols-rounded" style="font-size:17px;">edit_note</span> จดออเดอร์/บิล
                            </button>
                            <button class="secondary-btn" style="padding:6px 9px; display:flex; align-items:center; gap:4px; background:#1da1f2; color:white; border:none;" onclick="App.shareDeliveryBill('${bill.id}')" title="แชร์ข้อมูลจัดส่ง">
                                <span class="material-symbols-rounded" style="font-size:17px;">share</span>
                            </button>
                            <button class="secondary-btn" style="padding:6px 9px; display:flex; align-items:center; gap:4px; background:white; color:#c62828; border:1px solid #ef9a9a;" onclick="App.cancelDeliveryBill('${bill.id}')" title="ยกเลิกออเดอร์ส่ง">
                                <span class="material-symbols-rounded" style="font-size:17px;">delete</span>
                            </button>
                        </div>
                    </div>
                </div>
            `;
        }).join('')}
                </div>
            </div>
        `;
    },

    addNewTable: async () => {
        const tables = DB.getTables();
        const nextNum = tables.length > 0 ? tables[tables.length - 1].id + 1 : 1;
        const name = await App.prompt('ตั้งชื่อโต๊ะใหม่:', `โต๊ะ ${nextNum} `);
        if (name) {
            DB.addTable(name);
            App.renderTablesView(App.elements.viewContainer);
        }
    },

    removeTable: async (id, name) => {
        if (await App.confirm(`ยืนยันการลบ "${name}" ออกจากระบบหรือไม่ ? `)) {
            const success = DB.deleteTable(id);
            if (success) {
                App.renderTablesView(App.elements.viewContainer);
            } else {
                await App.alert('ไม่สามารถลบโต๊ะที่มีออเดอร์ค้างอยู่ได้');
            }
        }
    },

    openNewDeliveryModal: async () => {
        // Unified Handwritten Bill Pad + 3D Effect Keys for Delivery Orders!
        let pendingCartItems = null;
        if (App.state.cart.length > 0) {
            if (App.state.activeBill === null) {
                pendingCartItems = JSON.parse(JSON.stringify(App.state.cart));
            } else {
                await App.safeReplaceCart();
            }
        }

        const newBillId = DB.generateBillId();
        const timestamp = Date.now();
        const targetDate = new Date(timestamp + 30 * 60000); // Default scheduled +30 mins

        const deliveryDetails = {
            address: '',
            map: '',
            image: null
        };

        DB.parkCart([], 'ลูกค้าสั่งส่ง', timestamp, newBillId, targetDate.toISOString(), deliveryDetails, {
            deletionLog: [],
            dispatchedAt: null
        });

        const session = App._ensureTableBillSession(newBillId);
        if (!session) return;
        App._tablePadState = {
            tableId: session.table.id,
            expandedTimeRows: {},
            calculatedRows: {},
            allCalculated: false,
            quickSearch: '',
            pendingCartItems,
            editKeysMode: false,
            showDeliveryDetailsForm: true
        };
        App.showTableDetailsModal(session.table, session.bill);
    },

    openDeliveryBillPad: async (billId) => {
        const bill = DB.getParkedCarts().find(b => String(b.id) === String(billId));
        if (!bill) return;

        let pendingCartItems = null;
        if (App.state.cart.length > 0 && (!App.state.activeBill || App.state.activeBill.id !== bill.id)) {
            if (App.state.activeBill === null) {
                pendingCartItems = JSON.parse(JSON.stringify(App.state.cart));
            } else {
                await App.safeReplaceCart();
            }
        }

        const session = App._ensureTableBillSession(billId);
        if (!session) return;
        App._tablePadState = {
            tableId: session.table.id,
            expandedTimeRows: {},
            calculatedRows: {},
            allCalculated: false,
            quickSearch: '',
            pendingCartItems,
            editKeysMode: false,
            showDeliveryDetailsForm: Boolean(!bill.deliveryDetails?.address && (!bill.items || bill.items.length === 0))
        };
        App.showTableDetailsModal(session.table, session.bill);
    },

    toggleDeliveryInfoForm: (billId) => {
        App._tablePadState ||= { tableId: billId, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.showDeliveryDetailsForm = !App._tablePadState.showDeliveryDetailsForm;
        const session = App._ensureTableBillSession(billId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    saveDeliveryDetailsFromPad: (billId) => {
        const session = App._ensureTableBillSession(billId);
        if (!session) return;
        const { table, bill } = session;

        const nameEl = document.getElementById('dp-customer-name');
        const dtEl = document.getElementById('dp-scheduled-dt');
        const addrEl = document.getElementById('dp-address');
        const mapEl = document.getElementById('dp-map');

        if (nameEl) {
            bill.note = String(nameEl.value || '').trim() || 'ลูกค้าสั่งส่ง';
            table.name = bill.note;
        }
        if (dtEl && dtEl.value) {
            const parsed = new Date(dtEl.value);
            if (!Number.isNaN(parsed.getTime())) {
                bill.deliveryTime = parsed.toISOString();
            }
        }
        bill.deliveryDetails ||= { address: '', map: '', image: null };
        if (addrEl) bill.deliveryDetails.address = String(addrEl.value || '').trim();
        if (mapEl) bill.deliveryDetails.map = String(mapEl.value || '').trim();

        App._saveTableBillSession(table.id, bill);
    },

    uploadDeliveryPadImage: async (billId, inputEl) => {
        const file = inputEl?.files?.[0];
        if (!file) return;
        const session = App._ensureTableBillSession(billId);
        if (!session) return;
        const { table, bill } = session;
        try {
            const raw = await Utils.fileToBase64(file);
            const compressed = Utils.compressImage ? await Utils.compressImage(raw, 600, 0.7) : raw;
            bill.deliveryDetails ||= { address: '', map: '', image: null };
            bill.deliveryDetails.image = compressed;
            App._saveTableBillSession(table.id, bill);
            App.showTableDetailsModal(table, bill);
        } catch (err) {
            console.error(err);
        }
    },

    toggleDeliveryDispatched: async (billId) => {
        const session = App._ensureTableBillSession(billId);
        if (!session) return;
        const { table, bill } = session;
        if (!bill.dispatchedAt) {
            bill.dispatchedAt = Date.now();
            App.playScanFeedback(true);
        } else {
            const action = await App.confirm(
                `ออเดอร์นี้บันทึกเวลาออกส่งไว้เมื่อ ${new Date(bill.dispatchedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.\n\nต้องการอัปเดตเวลาออกส่งเป็นตอนนี้ หรือยกเลิกสถานะออกส่ง?\n(กด ตกลง = ยกเลิกสถานะออกส่งเพื่อกดใหม่)`,
                'สถานะการออกส่ง'
            );
            if (!action) return;
            bill.dispatchedAt = null;
        }
        App._saveTableBillSession(table.id, bill);
        const modal = document.getElementById('table-detail-modal');
        if (modal && !modal.classList.contains('hidden') && App._tablePadState && String(App._tablePadState.tableId) === String(billId)) {
            App.showTableDetailsModal(table, bill);
        }
    },

    pickPastCustomerForDelivery: (billId) => {
        const customers = DB.getCustomers ? DB.getCustomers() : [];
        const orders = DB.getOrders ? DB.getOrders() : [];
        // Merge past delivery orders customer info
        const pastList = [...customers];
        orders.filter(o => o.deliveryTime || o.deliveryDetails || o.orderType === 'delivery').forEach(o => {
            const label = (o.note || '').trim();
            if (!label || label === 'ลูกค้าสั่งส่ง') return;
            if (!pastList.some(c => (c.name || '').toLowerCase() === label.toLowerCase())) {
                pastList.push({
                    id: 'HIST-' + o.id,
                    name: label,
                    phone: '',
                    address: o.deliveryDetails?.address || '',
                    mapLink: o.deliveryDetails?.map || '',
                    image: o.deliveryDetails?.image || null
                });
            }
        });

        if (pastList.length === 0) {
            App.alert('ยังไม่มีประวัติลูกค้าเดิมในระบบ');
            return;
        }

        const existingOverlay = document.getElementById('pick-customer-overlay');
        if (existingOverlay) existingOverlay.remove();

        const html = `
            <div id="pick-customer-overlay" style="position:fixed; inset:0; background:rgba(15,23,42,0.65); z-index:32000; display:flex; align-items:center; justify-content:center; padding:12px;">
                <div style="background:#fff; width:100%; max-width:460px; max-height:82vh; border-radius:16px; display:flex; flex-direction:column; overflow:hidden; box-shadow:0 20px 50px rgba(0,0,0,0.35);">
                    <div style="padding:14px 16px; background:#0f172a; color:#fff; display:flex; justify-content:space-between; align-items:center;">
                        <strong style="font-size:16px;">👤 เลือกลูกค้าประจำ / ประวัติจัดส่งเดิม</strong>
                        <button type="button" onclick="document.getElementById('pick-customer-overlay').remove()" style="background:transparent; border:none; color:#fff; cursor:pointer;">
                            <span class="material-symbols-rounded">close</span>
                        </button>
                    </div>
                    <div style="padding:12px; overflow-y:auto; display:flex; flex-direction:column; gap:8px;">
                        ${pastList.slice(0, 30).map((c, idx) => `
                            <button type="button" onclick="App.applyCustomerToDeliveryPad('${billId}', ${idx})" style="text-align:left; background:#f8fafc; border:1px solid #cbd5e1; border-radius:10px; padding:10px 12px; cursor:pointer;">
                                <div style="font-weight:800; font-size:15px; color:#0f172a;">${Utils.escapeHTML(c.name || '')} ${c.phone ? '• ' + Utils.escapeHTML(c.phone) : ''}</div>
                                ${c.address ? `<div style="font-size:12.5px; color:#475569; margin-top:2px;">📍 ${Utils.escapeHTML(c.address)}</div>` : ''}
                            </button>
                        `).join('')}
                    </div>
                </div>
            </div>
        `;
        App._tempPastCustomersList = pastList.slice(0, 30);
        document.body.insertAdjacentHTML('beforeend', html);
    },

    applyCustomerToDeliveryPad: (billId, idx) => {
        const c = App._tempPastCustomersList?.[idx];
        document.getElementById('pick-customer-overlay')?.remove();
        if (!c) return;
        const session = App._ensureTableBillSession(billId);
        if (!session) return;
        const { table, bill } = session;
        bill.note = c.phone ? `${c.name} ${c.phone}`.trim() : c.name;
        table.name = bill.note;
        bill.deliveryDetails ||= { address: '', map: '', image: null };
        if (c.address) bill.deliveryDetails.address = c.address;
        if (c.mapLink) bill.deliveryDetails.map = c.mapLink;
        if (c.image) bill.deliveryDetails.image = c.image;
        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    showDeliveryImage: (billId) => {
        const parkedBills = DB.getParkedCarts();
        const bill = parkedBills.find(b => b.id === billId) || (DB.getOrders ? DB.getOrders().find(o => o.id === billId) : null);
        if (bill && bill.deliveryDetails && bill.deliveryDetails.image) {
            App.closeModals();
            const overlay = document.getElementById('modal-overlay');
            const modal = document.getElementById('price-check-modal');
            modal.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:15px;">
                    <h3 style="margin:0;">รูปสถานที่ส่ง</h3>
                    <button class="icon-btn" onclick="App.closeModals()"><span class="material-symbols-rounded">close</span></button>
                </div>
                <img src="${bill.deliveryDetails.image}" style="width:100%; max-height:70vh; object-fit:contain; border-radius:8px;">
            `;
            overlay.classList.remove('hidden');
            modal.classList.remove('hidden');
        }
    },

    shareDeliveryBill: async (billId) => {
        const parkedBills = DB.getParkedCarts();
        const bill = parkedBills.find(b => b.id === billId) || (DB.getOrders ? DB.getOrders().find(o => o.id === billId) : null);
        if (!bill) return;

        const dDate = new Date(bill.deliveryTime || bill.timestamp || Date.now());
        let timeStr = `${String(dDate.getHours()).padStart(2, '0')}:${String(dDate.getMinutes()).padStart(2, '0')}`;
        const today = new Date();
        if (dDate.getDate() !== today.getDate() || dDate.getMonth() !== today.getMonth()) {
            timeStr = `${dDate.getDate()}/${dDate.getMonth() + 1} ${timeStr}`;
        }

        const itemsLines = (bill.items || []).map((it, idx) => {
            const expr = App.formatTableTallyExpression(it);
            return `${idx + 1}. ${it.name} (${expr}) = ${Utils.formatCurrency(App.calcItemTotal(it))}`;
        }).join('\n');
        const total = (bill.items || []).reduce((s, i) => s + App.calcItemTotal(i), 0);

        let text = `🛵 ออเดอร์ส่ง: ${bill.note || 'ไม่ระบุชื่อ'}\n⏰ เวลานัดส่ง: ${timeStr} น.`;
        if (bill.dispatchedAt) {
            text += `\n🚀 ออกส่งเมื่อ: ${new Date(bill.dispatchedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })} น.`;
        }
        if (bill.deliveryDetails) {
            if (bill.deliveryDetails.address) text += `\n📍 ที่อยู่: ${bill.deliveryDetails.address}`;
            if (bill.deliveryDetails.map) text += `\n🗺️ แผนที่: ${bill.deliveryDetails.map}`;
        }
        if (itemsLines) {
            text += `\n\n📋 รายการสินค้า:\n${itemsLines}\n💰 ยอดรวมสุทธิ: ${Utils.formatCurrency(total)}`;
        }

        if (navigator.share) {
            try {
                await navigator.share({ title: 'ข้อมูลจัดส่ง', text: text });
            } catch (err) { console.log('Share canceled', err); }
        } else if (navigator.clipboard) {
            navigator.clipboard.writeText(text);
            App.alert('คัดลอกข้อมูลจัดส่งและรายการสินค้าแล้ว');
        }
    },

    restoreDelivery: async (billId) => {
        return App.openDeliveryBillPad(billId);
    },

    cancelDeliveryBill: async (billId) => {
        const bill = DB.getParkedCarts().find(item => String(item.id) === String(billId));
        if (!bill) return;
        const total = (bill.items || []).reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        const scheduled = bill.deliveryTime ? new Date(bill.deliveryTime).toLocaleString('th-TH', {
            dateStyle: 'short', timeStyle: 'short'
        }) : 'ไม่ระบุเวลา';
        const confirmed = await App.confirm(
            `ยืนยันยกเลิกออเดอร์ส่ง\nลูกค้า: ${bill.note || 'ไม่ระบุชื่อ'}\nนัด: ${scheduled}\nยอดรวม ${Utils.formatCurrency(total)}\n\nออเดอร์จะย้ายไปถังขยะและสามารถกู้คืนได้`,
            'ยกเลิกออเดอร์ส่ง'
        );
        if (!confirmed) return;
        App.closeBillSession(bill.id, 'cancelled');
        App.closeModals();
        App.renderView('tables');
        await App.alert('ยกเลิกออเดอร์ส่งแล้ว');
    },

    // --- Handwritten Table & Delivery Bill Pad Helpers ---
    normalizeTableItemAdditions: (item, fallbackAt = Date.now()) => {
        if (!item) return [];
        const unit = item.unitLabel || item.unit || '';
        if (!Array.isArray(item.additions) || item.additions.length === 0) {
            item.additions = [{
                qty: Math.max(1, Number(item.qty) || 1),
                at: item.addedAt || fallbackAt,
                unit,
                deleted: false,
                deletedAt: null
            }];
        } else {
            item.additions = item.additions
                .map(entry => ({
                    qty: Number(entry.qty) || 0,
                    at: entry.at || fallbackAt,
                    unit: entry.unit || unit,
                    deleted: Boolean(entry.deleted),
                    deletedAt: entry.deletedAt || null
                }))
                .filter(entry => entry.qty > 0);
        }
        const activeSumQty = item.additions
            .filter(entry => !entry.deleted)
            .reduce((sum, entry) => sum + entry.qty, 0);
        item.qty = activeSumQty;
        return item.additions;
    },

    formatTableTallyExpression: (item) => {
        if (!item) return '0';
        const additions = App.normalizeTableItemAdditions(item).filter(entry => !entry.deleted);
        if (!additions.length) return '0';
        const total = additions.reduce((sum, e) => sum + (Number(e.qty) || 0), 0);
        if (total <= 0) return '0';
        if (total < 5 && additions.length <= 4) {
            return additions.map(entry => String(entry.qty)).join(' + ');
        }
        const parts = [];
        let rem = total;
        while (rem >= 10) {
            parts.push('10');
            rem -= 10;
        }
        if (rem >= 5) {
            parts.push('5');
            rem -= 5;
        }
        while (rem > 0) {
            parts.push('1');
            rem -= 1;
        }
        return parts.join(' + ');
    },

    _ensureTableBillSession: (sessionKey) => {
        const tables = DB.getTables();
        const parkedBills = DB.getParkedCarts();

        // 1. Check if sessionKey matches an existing Delivery / Parked Bill ID directly
        const directDeliveryBill = parkedBills.find(b => String(b.id) === String(sessionKey) && b.deliveryTime);
        if (directDeliveryBill) {
            if (!Array.isArray(directDeliveryBill.deletionLog)) directDeliveryBill.deletionLog = [];
            directDeliveryBill.items = (directDeliveryBill.items || []).map(it => {
                App.normalizeTableItemAdditions(it, directDeliveryBill.timestamp);
                return it;
            });
            const virtualTable = {
                id: directDeliveryBill.id,
                name: directDeliveryBill.note || 'ออเดอร์ส่ง',
                billId: directDeliveryBill.id,
                isDelivery: true
            };
            return { table: virtualTable, bill: directDeliveryBill, tables, isDelivery: true };
        }

        // 2. Otherwise match a Dine-in Table by ID
        const table = tables.find(t => String(t.id) === String(sessionKey) || Number(t.id) === Number(sessionKey));
        if (!table) return null;
        let bill = table.billId ? parkedBills.find(b => b.id === table.billId) : null;
        if (!bill) {
            const newBillId = DB.generateBillId();
            const timestamp = Date.now();
            table.billId = newBillId;
            DB.saveTables(tables);
            DB.parkCart([], table.name, timestamp, newBillId, null, null, {
                deletionLog: [],
                tableId: table.id,
                tableName: table.name
            });
            bill = DB.getParkedCarts().find(b => b.id === newBillId) || {
                id: newBillId,
                note: table.name,
                timestamp,
                items: [],
                deletionLog: [],
                tableId: table.id,
                tableName: table.name
            };
        }
        if (!Array.isArray(bill.deletionLog)) {
            bill.deletionLog = [];
        }
        bill.tableId = table.id;
        bill.tableName = table.name;
        bill.items = (bill.items || []).map(it => {
            App.normalizeTableItemAdditions(it, bill.timestamp);
            return it;
        });
        return { table, bill, tables, isDelivery: false };
    },

    _saveTableBillSession: (sessionKey, bill) => {
        const tables = DB.getTables();
        const linkedTable = tables.find(t => String(t.id) === String(sessionKey) || String(t.billId) === String(bill.id));
        DB.parkCart(
            bill.items,
            bill.note || '',
            bill.timestamp,
            bill.id,
            bill.deliveryTime,
            bill.deliveryDetails,
            {
                deletionLog: Array.isArray(bill.deletionLog) ? bill.deletionLog : [],
                dispatchedAt: bill.dispatchedAt || null,
                tableId: linkedTable ? linkedTable.id : (bill.tableId || null),
                tableName: linkedTable ? linkedTable.name : (bill.tableName || null)
            }
        );
        if (App.state.activeBill && App.state.activeBill.id === bill.id) {
            App.state.cart = JSON.parse(JSON.stringify(bill.items));
            App.state.activeBill.note = bill.note;
            App.renderCart();
        }
        App.updateParkedBadge();
        if (App.state.currentView === 'tables') {
            App.renderTablesView(App.elements.viewContainer);
        }
    },

    handleTableClick: async (tableId) => {
        const tables = DB.getTables();
        const table = tables.find(t => Number(t.id) === Number(tableId));
        if (!table) return;

        let pendingCartItems = null;
        if (App.state.cart.length > 0 && (!App.state.activeBill || App.state.activeBill.id !== table.billId)) {
            if (App.state.activeBill === null) {
                pendingCartItems = JSON.parse(JSON.stringify(App.state.cart));
            } else {
                await App.safeReplaceCart();
            }
        }

        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        App._tablePadState = {
            tableId: session.table.id,
            expandedTimeRows: {},
            calculatedRows: {},
            allCalculated: false,
            quickSearch: '',
            pendingCartItems
        };
        App.showTableDetailsModal(session.table, session.bill);
    },

    confirmPendingCartToTable: (tableId) => {
        const state = App._tablePadState || {};
        const pending = state.pendingCartItems || [];
        if (!pending.length) return;
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const now = Date.now();

        pending.forEach(cartItem => {
            const addQty = Math.max(1, Number(cartItem.qty) || 1);
            const unit = cartItem.unitLabel || cartItem.unit || '';
            const existing = bill.items.find(i => String(i.id) === String(cartItem.id) || (i.name === cartItem.name && Number(i.price) === Number(cartItem.price)));
            if (existing) {
                App.normalizeTableItemAdditions(existing, bill.timestamp);
                existing.additions.push({ qty: addQty, at: now, unit, deleted: false, deletedAt: null });
                existing.qty = existing.additions.filter(e => !e.deleted).reduce((s, e) => s + e.qty, 0);
            } else {
                bill.items.push({
                    ...cartItem,
                    qty: addQty,
                    additions: [{ qty: addQty, at: now, unit, deleted: false, deletedAt: null }]
                });
            }
        });

        App.state.cart = [];
        App.state.activeBill = null;
        App.renderCart();
        state.pendingCartItems = null;
        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    discardPendingCartForTable: (tableId) => {
        if (App._tablePadState) App._tablePadState.pendingCartItems = null;
        const session = App._ensureTableBillSession(tableId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    saveTablePadNote: (tableId, newNote) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const trimmed = String(newNote || '').trim() || session.table.name;
        session.bill.note = trimmed;
        DB.updateParkedNote(session.bill.id, trimmed);
        if (App.state.currentView === 'tables') {
            App.renderTablesView(App.elements.viewContainer);
        }
    },

    editTableName: async (tableId, currentName) => {
        const newName = await App.prompt('แก้ไขชื่อโต๊ะ / ชื่อลูกค้า:', currentName);
        if (newName !== null) {
            App.saveTablePadNote(tableId, newName);
        }
    },

    _tableUndoStacks: {},

    _pushTableUndo: (tableId, bill, label = '') => {
        const key = String(tableId);
        if (!App._tableUndoStacks[key]) App._tableUndoStacks[key] = [];
        const stack = App._tableUndoStacks[key];
        stack.push({
            items: JSON.parse(JSON.stringify(bill.items || [])),
            deletionLog: JSON.parse(JSON.stringify(bill.deletionLog || [])),
            label: String(label || ''),
            at: Date.now()
        });
        if (stack.length > 25) stack.shift();
    },

    undoTableAction: (tableId) => {
        const key = String(tableId);
        const stack = App._tableUndoStacks[key];
        if (!stack || stack.length === 0) return;
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;

        const prev = stack.pop();
        bill.items = prev.items || [];
        bill.deletionLog = prev.deletionLog || [];
        App.playScanFeedback(true);
        App._tablePadState ||= { tableId: table.id, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.lastUndoNotice = prev.label ? `ย้อนกลับ: ${prev.label}` : 'ย้อนกลับรายการล่าสุดแล้ว';
        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    toggleTableQuickBar: (tableId) => {
        App._tablePadState ||= { tableId, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.showQuickBar = !App._tablePadState.showQuickBar;
        const session = App._ensureTableBillSession(tableId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    toggleTableDeletionLog: (tableId) => {
        App._tablePadState ||= { tableId, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.showDeletionLog = !App._tablePadState.showDeletionLog;
        const session = App._ensureTableBillSession(tableId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    deleteTableItemFromPad: async (tableId, itemIndex) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;

        const unitLabel = item.unitLabel || item.unit || 'ชิ้น';
        const confirmed = await App.confirm(
            `ยืนยันลบรายการนี้ออกจากโต๊ะทั้งหมด?\n\nสินค้า: ${item.name}\nจำนวนรวม: ${item.qty} ${unitLabel}`,
            'ลบรายการทั้งแถว'
        );
        if (!confirmed) return;

        App._pushTableUndo(table.id, bill, `ลบ ${item.name}`);
        const deletedAt = Date.now();
        if (!Array.isArray(bill.deletionLog)) bill.deletionLog = [];
        bill.deletionLog.push({
            id: 'DEL-' + deletedAt + '-' + Math.random().toString(36).slice(2, 6),
            itemId: item.id,
            itemName: item.name,
            qty: Number(item.qty) || 0,
            unit: unitLabel,
            price: Number(item.price) || 0,
            additionOrder: 'ทั้งแถว',
            addedAt: (item.additions && item.additions[0]?.at) || bill.timestamp || deletedAt,
            deletedAt
        });
        bill.items.splice(itemIndex, 1);
        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    closeTableRowActionSheet: () => {
        const sheet = document.getElementById('table-row-action-sheet');
        if (sheet) sheet.remove();
    },

    setTableItemExactQty: async (tableId, itemIndex, targetQty) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;

        const newQty = Math.floor(Number(targetQty));
        if (Number.isNaN(newQty)) return;
        if (newQty <= 0) {
            App.closeTableRowActionSheet();
            await App.deleteTableItemFromPad(tableId, itemIndex);
            return;
        }

        App.normalizeTableItemAdditions(item, bill.timestamp);
        const currentQty = Number(item.qty) || 0;
        if (newQty === currentQty) {
            App.closeTableRowActionSheet();
            return;
        }

        App._pushTableUndo(table.id, bill, `แก้ยอด ${item.name} (${currentQty} → ${newQty})`);
        App.playScanFeedback(true);

        const now = Date.now();
        const unitLabel = item.unitLabel || item.unit || '';

        if (newQty > currentQty) {
            item.additions.push({
                qty: newQty - currentQty,
                at: now,
                unit: unitLabel,
                deleted: false,
                deletedAt: null
            });
        } else {
            let diff = currentQty - newQty;
            for (let k = item.additions.length - 1; k >= 0 && diff > 0; k--) {
                const entry = item.additions[k];
                if (entry.deleted) continue;
                const eq = Number(entry.qty) || 0;
                if (eq <= diff) {
                    entry.deleted = true;
                    entry.deletedAt = now;
                    diff -= eq;
                } else {
                    entry.qty = eq - diff;
                    diff = 0;
                }
            }
        }

        item.qty = item.additions.filter(e => !e.deleted).reduce((sum, e) => sum + (Number(e.qty) || 0), 0);
        App._tablePadState ||= { tableId: table.id, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.lastFlashedRowIdx = itemIndex;
        App._saveTableBillSession(table.id, bill);
        App.closeTableRowActionSheet();
        App.showTableDetailsModal(table, bill);
    },

    getTableDisplayName: (item) => {
        if (!item) return '';
        const settings = DB.getSettings();
        const nickMap = settings.tableProductNicknames || {};
        const byId = item.id ? nickMap[String(item.id)] : '';
        return String(byId || item.shortName || item.name || '').trim();
    },

    editTableItemNickname: async (tableId, itemIndex) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;

        const currentDisp = App.getTableDisplayName(item);
        const stockProd = (App.state.products || []).find(p => String(p.id) === String(item.id));
        const stockHint = stockProd
            ? `\n(ชื่อจริงในสต็อก: "${stockProd.name}" — จะไม่ถูกเปลี่ยนแปลง)`
            : '\n(รายการคีย์เฉพาะหน้า — เปลี่ยนชื่อเรียกบนโต๊ะได้อิสระ)';

        const entered = await App.prompt(
            `ตั้งชื่อย่อ / ชื่อเรียกบนโต๊ะ:${stockHint}\n(เว้นว่างเพื่อกลับไปใช้ชื่อเดิม)`,
            currentDisp
        );
        if (entered === null) return;

        const trimmed = String(entered).trim();
        App._pushTableUndo(table.id, bill, `เปลี่ยนชื่อย่อ ${currentDisp}`);

        const settings = DB.getSettings();
        const nickMap = { ...(settings.tableProductNicknames || {}) };
        if (trimmed && trimmed !== item.name) {
            item.shortName = trimmed;
            if (item.id) nickMap[String(item.id)] = trimmed;
        } else {
            delete item.shortName;
            if (item.id) delete nickMap[String(item.id)];
        }
        await DB.saveSettings({ tableProductNicknames: nickMap });
        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    promoteCustomTableItemToStock: async (tableId, itemIndex) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;

        const realName = await App.prompt(
            `บันทึก "${item.name}" เข้าสต็อกสินค้าของร้าน\nตั้งชื่อจริงในสต็อก (สามารถไปเติมบาร์โค้ด/ต้นทุน/จำนวนสต็อกในหน้าสต็อกภายหลังได้):`,
            item.name
        );
        if (realName === null) return;
        const trimmedName = String(realName).trim();
        if (!trimmedName) return;

        const newProd = {
            id: 'P-' + Date.now() + '-' + Math.random().toString(36).slice(2, 5),
            name: trimmedName,
            price: Number(item.price) || 0,
            cost: 0,
            stock: 0,
            unit: item.unitLabel || item.unit || 'ชิ้น',
            group: 'โต๊ะ/เครื่องดื่ม',
            barcode: '',
            createdAt: Date.now()
        };

        await DB.addProduct(newProd);
        App.state.products = DB.getProducts();

        // Preserve any nickname if different from stock name
        const oldDisp = App.getTableDisplayName(item);
        item.id = newProd.id;
        item.name = newProd.name;
        item.isQuick = false;
        if (oldDisp && oldDisp !== newProd.name) {
            item.shortName = oldDisp;
            const settings = DB.getSettings();
            const nickMap = { ...(settings.tableProductNicknames || {}) };
            nickMap[String(newProd.id)] = oldDisp;
            await DB.saveSettings({ tableProductNicknames: nickMap });
        }

        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
        await App.alert(`บันทึก "${newProd.name}" เข้าสต็อกเรียบร้อยแล้ว!\nตอนเช็คบิลระบบจะตัดสต็อกให้อัตโนมัติ (ติดลบได้หากยังไม่เติมสต็อก) และคุณสามารถไปเติมบาร์โค้ด/ต้นทุนในหน้าสต็อกได้ทุกเมื่อครับ`);
    },

    saveTableRowAllEdits: async (tableId, itemIndex, newShortName, newPriceVal, newQtyVal) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;

        const newQty = Math.floor(Number(newQtyVal));
        const newPrice = Number(newPriceVal);
        if (Number.isNaN(newQty)) return;
        if (newQty <= 0) {
            App.closeTableRowActionSheet();
            await App.deleteTableItemFromPad(tableId, itemIndex);
            return;
        }

        App._pushTableUndo(table.id, bill, `แก้ไข ${App.getTableDisplayName(item)}`);
        App.playScanFeedback(true);

        // 1. Update Nickname (without touching real stock product name)
        const trimmedNick = String(newShortName || '').trim();
        const settings = DB.getSettings();
        const nickMap = { ...(settings.tableProductNicknames || {}) };
        if (trimmedNick && trimmedNick !== item.name) {
            item.shortName = trimmedNick;
            if (item.id) nickMap[String(item.id)] = trimmedNick;
        } else {
            delete item.shortName;
            if (item.id) delete nickMap[String(item.id)];
        }
        await DB.saveSettings({ tableProductNicknames: nickMap });

        // 2. Update Price
        if (!Number.isNaN(newPrice) && newPrice >= 0) {
            item.price = newPrice;
        }

        // 3. Update Exact Total Quantity
        App.normalizeTableItemAdditions(item, bill.timestamp);
        const currentQty = Number(item.qty) || 0;
        if (newQty !== currentQty) {
            const now = Date.now();
            const unitLabel = item.unitLabel || item.unit || '';
            if (newQty > currentQty) {
                item.additions.push({ qty: newQty - currentQty, at: now, unit: unitLabel, deleted: false, deletedAt: null });
            } else {
                let diff = currentQty - newQty;
                for (let k = item.additions.length - 1; k >= 0 && diff > 0; k--) {
                    const entry = item.additions[k];
                    if (entry.deleted) continue;
                    const eq = Number(entry.qty) || 0;
                    if (eq <= diff) {
                        entry.deleted = true;
                        entry.deletedAt = now;
                        diff -= eq;
                    } else {
                        entry.qty = eq - diff;
                        diff = 0;
                    }
                }
            }
            item.qty = item.additions.filter(e => !e.deleted).reduce((sum, e) => sum + (Number(e.qty) || 0), 0);
        }

        App._tablePadState ||= { tableId: table.id, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.lastFlashedRowIdx = itemIndex;
        App._saveTableBillSession(table.id, bill);
        App.closeTableRowActionSheet();
        App.showTableDetailsModal(table, bill);
    },

    openTableRowActionSheet: (tableId, itemIndex) => {
        App.closeTableRowActionSheet();
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;

        App.normalizeTableItemAdditions(item, bill.timestamp);
        const unitLabel = item.unitLabel || item.unit || 'ชิ้น';
        const dispName = App.getTableDisplayName(item);
        const stockProd = (App.state.products || []).find(p => String(p.id) === String(item.id));
        const modal = document.getElementById('table-detail-modal');
        if (!modal) return;

        const sheet = document.createElement('div');
        sheet.id = 'table-row-action-sheet';
        sheet.className = 'tally-action-sheet-backdrop';
        sheet.innerHTML = `
            <div class="tally-action-sheet" onclick="event.stopPropagation()">
                <div class="tally-action-sheet-header">
                    <div style="min-width:0; flex:1;">
                        <div style="font-size:16px; font-weight:900; color:#0f172a; line-height:1.2;">✏️ แก้ไขรายการ</div>
                        ${stockProd ? `<div style="font-size:11.5px; color:#047857; margin-top:2px;">📦 สต็อก: ${Utils.escapeHTML(stockProd.name)} (เหลือ ${stockProd.stock ?? 0})</div>` : `<div style="font-size:11.5px; color:#d97706; margin-top:2px;">✏️ คีย์เฉพาะหน้า (ยังไม่ผูกสต็อก)</div>`}
                    </div>
                    <button type="button" class="icon-btn" onclick="App.closeTableRowActionSheet()" style="width:34px; height:34px; border-radius:50%; background:#f1f5f9;">
                        <span class="material-symbols-rounded" style="font-size:20px;">close</span>
                    </button>
                </div>

                <div style="display:grid; grid-template-columns: 1.6fr 1fr; gap:8px; margin-bottom:10px;">
                    <div>
                        <label style="font-size:11.5px; font-weight:800; color:#64748b; display:block; margin-bottom:3px;">ชื่อเรียกบนโต๊ะ (ไม่แก้ชื่อสต็อก)</label>
                        <input type="text" id="tally-edit-nick" value="${Utils.escapeHTML(dispName)}" style="width:100%; padding:8px 10px; font-size:14.5px; font-weight:800; border:1.5px solid #cbd5e1; border-radius:10px; box-sizing:border-box;">
                    </div>
                    <div>
                        <label style="font-size:11.5px; font-weight:800; color:#64748b; display:block; margin-bottom:3px;">ราคา/${Utils.escapeHTML(unitLabel)}</label>
                        <input type="number" id="tally-edit-price" min="0" step="1" inputmode="decimal" value="${Number(item.price) || 0}" style="width:100%; padding:8px 10px; font-size:14.5px; font-weight:800; border:1.5px solid #cbd5e1; border-radius:10px; box-sizing:border-box; text-align:right;">
                    </div>
                </div>

                <div style="font-size:11.5px; font-weight:800; color:#64748b; margin-bottom:5px;">จำนวนรวมทั้งหมด (${Utils.escapeHTML(unitLabel)})</div>
                <div class="tally-stepper-row">
                    <button type="button" class="tally-stepper-btn minus" id="tally-step-minus" aria-label="ลดจำนวน">−</button>
                    <input type="number" id="tally-step-input" class="tally-stepper-input" min="0" step="1" inputmode="numeric" value="${item.qty}">
                    <button type="button" class="tally-stepper-btn plus" id="tally-step-plus" aria-label="เพิ่มจำนวน">+</button>
                </div>
                <button type="button" id="tally-step-save" class="primary-btn" style="width:100%; margin-top:10px; min-height:44px; font-size:15px; font-weight:900; background:#15803d; display:flex; align-items:center; justify-content:center; gap:6px;">
                    <span class="material-symbols-rounded" style="font-size:20px;">check_circle</span>
                    บันทึกการแก้ไข
                </button>

                <div class="tally-sheet-actions" style="margin-top:10px;">
                    ${!stockProd ? `
                        <button type="button" class="tally-sheet-action-item" style="background:#fffbeb; border-color:#fcd34d; color:#92400e;" onclick="App.closeTableRowActionSheet(); App.promoteCustomTableItemToStock('${table.id}', ${itemIndex})">
                            <span class="material-symbols-rounded" style="color:#d97706;">inventory_2</span>
                            <span>บันทึกเข้าสต็อกสินค้า (ไปเติมข้อมูลภายหลังได้)</span>
                        </button>
                    ` : ''}
                    <button type="button" class="tally-sheet-action-item" onclick="App.closeTableRowActionSheet(); App.toggleTableRowTimeLog('${table.id}', ${itemIndex})">
                        <span class="material-symbols-rounded" style="color:#7c3aed;">schedule</span>
                        <span>ดู / ซ่อนประวัติเวลาสั่งและลบรายครั้ง</span>
                    </button>
                    <button type="button" class="tally-sheet-action-item danger" onclick="App.closeTableRowActionSheet(); App.deleteTableItemFromPad('${table.id}', ${itemIndex})">
                        <span class="material-symbols-rounded">delete_forever</span>
                        <span>ลบรายการนี้ออกจากโต๊ะทั้งแถว</span>
                    </button>
                </div>
            </div>
        `;
        sheet.addEventListener('click', () => App.closeTableRowActionSheet());
        modal.appendChild(sheet);

        const nickInput = sheet.querySelector('#tally-edit-nick');
        const priceInput = sheet.querySelector('#tally-edit-price');
        const qtyInput = sheet.querySelector('#tally-step-input');
        const minusBtn = sheet.querySelector('#tally-step-minus');
        const plusBtn = sheet.querySelector('#tally-step-plus');
        const saveBtn = sheet.querySelector('#tally-step-save');

        const doSave = () => App.saveTableRowAllEdits(table.id, itemIndex, nickInput.value, priceInput.value, qtyInput.value);

        minusBtn?.addEventListener('click', () => {
            qtyInput.value = Math.max(0, (parseInt(qtyInput.value, 10) || 0) - 1);
        });
        plusBtn?.addEventListener('click', () => {
            qtyInput.value = Math.max(0, (parseInt(qtyInput.value, 10) || 0) + 1);
        });
        qtyInput?.addEventListener('focus', () => qtyInput.select());
        priceInput?.addEventListener('focus', () => priceInput.select());
        [nickInput, priceInput, qtyInput].forEach(el => {
            el?.addEventListener('keydown', (e) => {
                if (e.key === 'Enter') { e.preventDefault(); doSave(); }
            });
        });
        saveBtn?.addEventListener('click', doSave);
    },

    _bindTableRowInteractions: (modal, tableId) => {
        if (!modal) return;
        const rows = modal.querySelectorAll('.tally-row-card[data-row-idx]');
        rows.forEach((row) => {
            const idx = Number(row.getAttribute('data-row-idx'));
            let pressTimer = null;
            let longPressed = false;
            let moved = false;
            let startX = 0;
            let startY = 0;
            let ignoreMouse = false;

            const clearTimer = () => {
                if (pressTimer) {
                    clearTimeout(pressTimer);
                    pressTimer = null;
                }
                row.classList.remove('pressing');
            };

            const isExcludedTarget = (target) => {
                return Boolean(target && target.closest('[data-no-row-tap="1"]'));
            };

            const startPress = (x, y, target) => {
                if (isExcludedTarget(target)) return;
                longPressed = false;
                moved = false;
                startX = x;
                startY = y;
                row.classList.add('pressing');
                pressTimer = setTimeout(() => {
                    longPressed = true;
                    row.classList.remove('pressing');
                    if (navigator.vibrate) {
                        try { navigator.vibrate(25); } catch (_) {}
                    }
                    App.openTableRowActionSheet(tableId, idx);
                }, 430);
            };

            const movePress = (x, y) => {
                if (!pressTimer) return;
                if (Math.abs(x - startX) > 10 || Math.abs(y - startY) > 10) {
                    moved = true;
                    clearTimer();
                }
            };

            const endPress = () => {
                clearTimer();
            };

            row.addEventListener('touchstart', (e) => {
                ignoreMouse = true;
                const t = e.touches[0];
                if (t) startPress(t.clientX, t.clientY, e.target);
            }, { passive: true });

            row.addEventListener('touchmove', (e) => {
                const t = e.touches[0];
                if (t) movePress(t.clientX, t.clientY);
            }, { passive: true });

            row.addEventListener('touchend', (e) => {
                if (longPressed) {
                    e.preventDefault();
                }
                endPress();
                setTimeout(() => { ignoreMouse = false; }, 350);
            });

            row.addEventListener('touchcancel', clearTimer);

            row.addEventListener('mousedown', (e) => {
                if (ignoreMouse || e.button !== 0) return;
                startPress(e.clientX, e.clientY, e.target);
            });

            row.addEventListener('mousemove', (e) => {
                if (ignoreMouse) return;
                movePress(e.clientX, e.clientY);
            });

            row.addEventListener('mouseup', () => {
                if (ignoreMouse) return;
                endPress();
            });

            row.addEventListener('mouseleave', clearTimer);
            row.addEventListener('contextmenu', (e) => {
                if (!isExcludedTarget(e.target)) {
                    e.preventDefault();
                    clearTimer();
                    App.openTableRowActionSheet(tableId, idx);
                }
            });
        });
    },

    addTableItemQty: async (tableId, itemIndex, deltaQty = 1, askCustom = false) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;

        let qtyToAdd = Number(deltaQty) || 1;
        if (askCustom) {
            const entered = await App.prompt(`ระบุจำนวน "${item.name}" ที่ต้องการจดเพิ่ม (+):`, '1');
            if (entered === null) return;
            qtyToAdd = Number(entered);
            if (!qtyToAdd || qtyToAdd <= 0) return;
        }

        App._pushTableUndo(table.id, bill, `+${qtyToAdd} ${item.name}`);
        App.playScanFeedback(true);

        App.normalizeTableItemAdditions(item, bill.timestamp);
        item.additions.push({
            qty: qtyToAdd,
            at: Date.now(),
            unit: item.unitLabel || item.unit || '',
            deleted: false,
            deletedAt: null
        });
        item.qty = item.additions.filter(e => !e.deleted).reduce((sum, e) => sum + e.qty, 0);
        App._tablePadState ||= { tableId: table.id, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.lastUndoNotice = '';

        // Instant in-place DOM update when time log is collapsed & modal is open (zero-delay tap on Sunmi V3)
        const modal = document.getElementById('table-detail-modal');
        const rowEl = modal && modal.querySelector(`.tally-row-card[data-row-idx="${itemIndex}"]`);
        const isTimeExpanded = !!App._tablePadState.expandedTimeRows[itemIndex];
        if (!askCustom && rowEl && !isTimeExpanded) {
            const exprEl = rowEl.querySelector('.tally-expr-text');
            if (exprEl) exprEl.textContent = App.formatTableTallyExpression(item);

            const calcEl = rowEl.querySelector('.tally-inline-calc');
            if (calcEl) {
                const unitLabel = item.unitLabel || item.unit || 'ชิ้น';
                calcEl.innerHTML = `• ${item.qty} ${Utils.escapeHTML(unitLabel)} = <strong>${Utils.formatCurrency(App.calcItemTotal(item))}</strong>`;
            }

            rowEl.classList.remove('tally-flash-added');
            void rowEl.offsetWidth;
            rowEl.classList.add('tally-flash-added');

            const totalQty = bill.items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
            const billTotal = bill.items.reduce((sum, it) => sum + App.calcItemTotal(it), 0);
            const qtySummaryEl = modal.querySelector('#tp-total-qty-text');
            const totalAmtEl = modal.querySelector('#tp-total-amount-text');
            if (qtySummaryEl) qtySummaryEl.textContent = `รวมทั้งหมด (${bill.items.length} รายการ • ${totalQty} ชิ้น)`;
            if (totalAmtEl) totalAmtEl.textContent = Utils.formatCurrency(billTotal);

            const undoBtn = modal.querySelector('.tally-undo-btn');
            if (undoBtn) {
                const undoCount = (App._tableUndoStacks[String(table.id)] || []).length;
                undoBtn.disabled = undoCount === 0;
                undoBtn.classList.toggle('active', undoCount > 0);
                let badge = undoBtn.querySelector('.tally-undo-badge');
                if (undoCount > 0) {
                    if (!badge) {
                        badge = document.createElement('span');
                        badge.className = 'tally-undo-badge';
                        undoBtn.appendChild(badge);
                    }
                    badge.textContent = String(undoCount);
                } else if (badge) {
                    badge.remove();
                }
            }

            setTimeout(() => App._saveTableBillSession(table.id, bill), 0);
            return;
        }

        App._tablePadState.lastFlashedRowIdx = itemIndex;
        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    removeTableAdditionEntry: async (tableId, itemIndex, additionIndex = -1) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;
        App.normalizeTableItemAdditions(item, bill.timestamp);

        let targetIdx = Number(additionIndex);
        if (!Number.isInteger(targetIdx) || targetIdx < 0) {
            for (let k = item.additions.length - 1; k >= 0; k--) {
                if (!item.additions[k].deleted) {
                    targetIdx = k;
                    break;
                }
            }
        }

        const target = item.additions[targetIdx];
        if (!target || target.deleted) return;

        const unitLabel = target.unit || item.unitLabel || item.unit || 'ชิ้น';
        const addedTimeStr = new Date(target.at || bill.timestamp || Date.now()).toLocaleString('th-TH', {
            day: '2-digit', month: '2-digit', year: '2-digit',
            hour: '2-digit', minute: '2-digit', second: '2-digit'
        });
        const activeAdditions = item.additions.filter(e => !e.deleted);
        const isLastActive = activeAdditions.length <= 1;

        const confirmMsg = isLastActive
            ? `ยืนยันการลบรายการ?
สินค้า: ${item.name}
รายการที่จะลบ: ครั้งที่ ${targetIdx + 1} (+${target.qty} ${unitLabel})
สั่งเมื่อ: ${addedTimeStr} น.

(เนื่องจากเป็นยอดสุดท้ายของรายการนี้ ระบบจะนำออกจากยอดคิดเงิน แต่จะยังคงเก็บประวัติการลบไว้ให้ตรวจสอบ)`
            : `ยืนยันการลบรายการ?
สินค้า: ${item.name}
รายการที่จะลบ: ครั้งที่ ${targetIdx + 1} (+${target.qty} ${unitLabel})
สั่งเมื่อ: ${addedTimeStr} น.

(ระบบจะบันทึกเวลาที่ลบไว้ในประวัติของรายการนี้)`;

        const confirmed = await App.confirm(confirmMsg, 'ยืนยันการลบรายการ');
        if (!confirmed) return;

        App._pushTableUndo(table.id, bill, `ลบ ${item.name} (−${target.qty})`);
        const deletedAt = Date.now();
        target.deleted = true;
        target.deletedAt = deletedAt;

        if (!Array.isArray(bill.deletionLog)) bill.deletionLog = [];
        bill.deletionLog.push({
            id: 'DEL-' + deletedAt + '-' + Math.random().toString(36).slice(2, 6),
            itemId: item.id,
            itemName: item.name,
            qty: target.qty,
            unit: unitLabel,
            price: Number(item.price) || 0,
            additionOrder: targetIdx + 1,
            addedAt: target.at || bill.timestamp || deletedAt,
            deletedAt
        });

        const remainingActive = item.additions.filter(e => !e.deleted);
        item.qty = remainingActive.reduce((sum, e) => sum + e.qty, 0);

        if (remainingActive.length === 0) {
            bill.items.splice(itemIndex, 1);
        } else {
            App._tablePadState ||= { tableId: table.id, expandedTimeRows: {}, calculatedRows: {} };
            App._tablePadState.expandedTimeRows[itemIndex] = true;
        }

        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    _getTableEffectKeyVisual: (name = '', group = '', index = 0) => {
        const text = `${name} ${group}`.toLowerCase();
        if (text.includes('น้ำแข็ง')) return { emoji: '🧊', theme: 'theme-ice' };
        if (text.includes('แก้ว')) return { emoji: '🥃', theme: 'theme-ice' };
        if (text.includes('โซดา')) return { emoji: '🫧', theme: 'theme-spirit' };
        if (text.includes('เบียร์') || text.includes('สิงห์') || text.includes('ช้าง') || text.includes('ลีโอ') || text.includes('ไฮเนเก้น')) {
            return { emoji: '🍺', theme: 'theme-beer' };
        }
        if (text.includes('เหล้า') || text.includes('หงส์') || text.includes('แสงโสม') || text.includes('รีเจนซี่') || text.includes('285') || text.includes('เบลนด์')) {
            return { emoji: '🥃', theme: 'theme-spirit' };
        }
        if (text.includes('โค้ก') || text.includes('เป๊ปซี่') || text.includes('น้ำเปล่า') || text.includes('น้ำดื่ม') || text.includes('สไปรท์') || text.includes('แฟนต้า') || text.includes('น้ำอัดลม')) {
            return { emoji: '🥤', theme: 'theme-drink' };
        }
        if (text.includes('มาม่า') || text.includes('ถั่ว') || text.includes('กับแกล้ม') || text.includes('ขนม') || text.includes('ยำ') || text.includes('ลูกชิ้น')) {
            return { emoji: '🍜', theme: 'theme-food' };
        }
        const fallbackThemes = ['theme-ice', 'theme-beer', 'theme-drink', 'theme-spirit', 'theme-food', 'theme-default'];
        const fallbackEmojis = ['⚡', '🛒', '✨', '📦', '🍽️', '🏷️'];
        return {
            emoji: fallbackEmojis[index % fallbackEmojis.length],
            theme: fallbackThemes[index % fallbackThemes.length]
        };
    },

    quickAddProductToTable: (tableId, productId) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;

        if (App._tablePadState && App._tablePadState.editKeysMode) {
            App.togglePinTableEffectKey(tableId, productId);
            return;
        }

        const settings = DB.getSettings();
        const customKey = Array.isArray(settings.tableCustomEffectKeys)
            ? settings.tableCustomEffectKeys.find(k => String(k.id) === String(productId))
            : null;
        const product = customKey || App.state.products.find(p => String(p.id) === String(productId));
        if (!product) return;

        App._pushTableUndo(table.id, bill, `+1 ${product.name}`);
        App.playScanFeedback(true);

        const now = Date.now();
        const unit = product.unitLabel || product.unit || '';
        const existing = bill.items.find(i => String(i.id) === String(product.id) || (i.name === product.name && Number(i.price) === Number(product.price)));
        if (existing) {
            App.normalizeTableItemAdditions(existing, bill.timestamp);
            existing.additions.push({ qty: 1, at: now, unit, deleted: false, deletedAt: null });
            existing.qty = existing.additions.filter(e => !e.deleted).reduce((sum, e) => sum + e.qty, 0);
        } else {
            bill.items.push({
                ...product,
                qty: 1,
                additions: [{ qty: 1, at: now, unit, deleted: false, deletedAt: null }]
            });
        }
        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    toggleTableKeyEditMode: (tableId) => {
        App._tablePadState ||= { tableId, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.editKeysMode = !App._tablePadState.editKeysMode;
        const session = App._ensureTableBillSession(tableId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    togglePinTableEffectKey: async (tableId, productId) => {
        const settings = DB.getSettings();
        let pinnedIds = Array.isArray(settings.tablePinnedKeyIds) ? settings.tablePinnedKeyIds.map(String) : null;
        if (!pinnedIds) {
            pinnedIds = App._getDefaultTableKeyCandidates().map(p => String(p.id));
        }
        const pid = String(productId);
        if (pinnedIds.includes(pid)) {
            pinnedIds = pinnedIds.filter(id => id !== pid);
        } else {
            pinnedIds.unshift(pid);
        }
        await DB.saveSettings({ tablePinnedKeyIds: pinnedIds });
        const session = App._ensureTableBillSession(tableId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    resetTableEffectKeys: async (tableId) => {
        if (!await App.confirm('รีเซ็ตแผงปุ่มคีย์ด่วนกลับเป็นค่าเริ่มต้นใช่หรือไม่?', 'รีเซ็ตปุ่มคีย์')) return;
        await DB.saveSettings({ tablePinnedKeyIds: null, tableCustomEffectKeys: [] });
        if (App._tablePadState) App._tablePadState.editKeysMode = false;
        const session = App._ensureTableBillSession(tableId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    addCustomHandwrittenItemToTable: async (tableId, saveAsKey = false) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;

        const nameEl = document.getElementById('tp-custom-name');
        const qtyEl = document.getElementById('tp-custom-qty');
        const unitEl = document.getElementById('tp-custom-unit');
        const priceEl = document.getElementById('tp-custom-price');

        const name = String(nameEl?.value || '').trim();
        const qty = Math.max(1, Number(qtyEl?.value) || 1);
        const unit = String(unitEl?.value || '').trim();
        const price = Math.max(0, Number(priceEl?.value) || 0);

        if (!name) {
            nameEl?.focus();
            return;
        }

        const now = Date.now();
        const customId = 'TBL-' + now + '-' + Math.random().toString(36).slice(2, 6);

        if (saveAsKey) {
            const settings = DB.getSettings();
            const customKeys = Array.isArray(settings.tableCustomEffectKeys) ? settings.tableCustomEffectKeys.slice() : [];
            const newKeyObj = {
                id: customId,
                name,
                price,
                unitLabel: unit || 'ชิ้น',
                isQuick: true
            };
            customKeys.unshift(newKeyObj);
            let pinnedIds = Array.isArray(settings.tablePinnedKeyIds)
                ? settings.tablePinnedKeyIds.map(String)
                : App._getDefaultTableKeyCandidates().map(p => String(p.id));
            pinnedIds.unshift(customId);
            await DB.saveSettings({ tableCustomEffectKeys: customKeys, tablePinnedKeyIds: pinnedIds });
        }

        App._pushTableUndo(table.id, bill, `จด ${name} (+${qty})`);
        App.playScanFeedback(true);

        const existing = bill.items.find(i => i.name.trim().toLowerCase() === name.toLowerCase() && (price === 0 || Number(i.price) === price));
        if (existing) {
            App.normalizeTableItemAdditions(existing, bill.timestamp);
            if (price > 0) existing.price = price;
            if (unit) existing.unitLabel = unit;
            existing.additions.push({ qty, at: now, unit: unit || existing.unitLabel || '', deleted: false, deletedAt: null });
            existing.qty = existing.additions.filter(e => !e.deleted).reduce((sum, e) => sum + e.qty, 0);
        } else {
            bill.items.push({
                id: customId,
                name,
                price,
                qty,
                unitLabel: unit || 'ชิ้น',
                isQuick: true,
                additions: [{ qty, at: now, unit: unit || '', deleted: false, deletedAt: null }]
            });
        }

        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    updateTableItemPrice: async (tableId, itemIndex) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const item = bill.items[itemIndex];
        if (!item) return;
        const entered = await App.prompt(`ตั้งราคาต่อหน่วยของ "${item.name}" (บาท):`, String(item.price || 0));
        if (entered === null) return;
        const newPrice = Number(entered);
        if (Number.isNaN(newPrice) || newPrice < 0) return;
        App._pushTableUndo(table.id, bill, `แก้ราคา ${item.name}`);
        item.price = newPrice;
        App._saveTableBillSession(table.id, bill);
        App.showTableDetailsModal(table, bill);
    },

    toggleTableRowTimeLog: (tableId, itemIndex) => {
        App._tablePadState ||= { tableId, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.expandedTimeRows[itemIndex] = !App._tablePadState.expandedTimeRows[itemIndex];
        const session = App._ensureTableBillSession(tableId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    toggleTableRowCalculation: (tableId, itemIndex) => {
        App._tablePadState ||= { tableId, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.calculatedRows[itemIndex] = !App._tablePadState.calculatedRows[itemIndex];
        const session = App._ensureTableBillSession(tableId);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    calculateAllTableRows: (tableId) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        App._tablePadState ||= { tableId, expandedTimeRows: {}, calculatedRows: {} };
        const nextState = !App._tablePadState.allCalculated;
        App._tablePadState.allCalculated = nextState;
        session.bill.items.forEach((_, idx) => {
            App._tablePadState.calculatedRows[idx] = nextState;
        });
        App.showTableDetailsModal(session.table, session.bill);
    },

    filterTableQuickProducts: (tableId, query) => {
        App._tablePadState ||= { tableId, expandedTimeRows: {}, calculatedRows: {} };
        App._tablePadState.quickSearch = String(query || '');
        const container = document.getElementById('tp-quick-chips-container');
        if (!container) return;
        const session = App._ensureTableBillSession(tableId);
        container.innerHTML = App._renderTableQuickChipsHtml(tableId, App._tablePadState.quickSearch, session?.bill);
    },

    _getDefaultTableKeyCandidates: () => {
        const allProducts = App.state.products || [];
        const settings = DB.getSettings();
        const customKeys = Array.isArray(settings.tableCustomEffectKeys) ? settings.tableCustomEffectKeys : [];
        const combined = [...customKeys, ...allProducts];

        const tableKeywords = ['น้ำแข็ง', 'แก้ว', 'โซดา', 'เบียร์', 'เหล้า', 'สิงห์', 'ช้าง', 'ลีโอ', 'หงส์', 'รีเจนซี่', 'แสงโสม', 'โค้ก', 'น้ำเปล่า', 'มาม่า', 'ถั่ว', 'กับแกล้ม'];
        const bulkKeywords = ['ลัง', '1ลัง', 'ยกลัง', 'แพ็ค', 'โหล', 'หีบ'];

        return combined.slice().sort((a, b) => {
            const aName = (a.name || '').toLowerCase();
            const bName = (b.name || '').toLowerCase();
            const aBulk = bulkKeywords.some(k => aName.includes(k));
            const bBulk = bulkKeywords.some(k => bName.includes(k));
            const aTable = tableKeywords.some(k => aName.includes(k) || (a.group || '').toLowerCase().includes(k));
            const bTable = tableKeywords.some(k => bName.includes(k) || (b.group || '').toLowerCase().includes(k));

            const aScore = (aTable ? 10 : 0) - (aBulk ? 8 : 0);
            const bScore = (bTable ? 10 : 0) - (bBulk ? 8 : 0);
            if (bScore !== aScore) return bScore - aScore;
            return (b.salesCount || 0) - (a.salesCount || 0);
        }).slice(0, 12);
    },

    _renderTableQuickChipsHtml: (tableId, query = '', bill = null) => {
        const q = String(query || '').trim().toLowerCase();
        const settings = DB.getSettings();
        const customKeys = Array.isArray(settings.tableCustomEffectKeys) ? settings.tableCustomEffectKeys : [];
        const allProducts = [...customKeys, ...(App.state.products || [])];
        const editMode = Boolean(App._tablePadState && App._tablePadState.editKeysMode);
        const pinnedIds = Array.isArray(settings.tablePinnedKeyIds) ? settings.tablePinnedKeyIds.map(String) : null;

        let candidates = [];
        if (q) {
            candidates = allProducts.filter(p =>
                (p.name || '').toLowerCase().includes(q) ||
                (p.group || '').toLowerCase().includes(q) ||
                (p.barcode || '').includes(q)
            ).slice(0, 18);
        } else if (pinnedIds && pinnedIds.length > 0) {
            const mapById = new Map(allProducts.map(p => [String(p.id), p]));
            candidates = pinnedIds.map(id => mapById.get(String(id))).filter(Boolean);
        } else {
            candidates = App._getDefaultTableKeyCandidates();
        }

        if (!candidates.length) {
            return '<div style="grid-column: 1 / -1; font-size:13px; color:#cbd5e1; text-align:center; padding:12px 4px;">ไม่พบปุ่มสินค้า — พิมพ์ค้นหาหรือกด "+ปุ่มคีย์" ด้านล่างได้เลย</div>';
        }

        const billItems = bill?.items || [];

        return candidates.map((p, idx) => {
            const { emoji, theme } = App._getTableEffectKeyVisual(p.name, p.group, idx);
            const inBillItem = billItems.find(i => String(i.id) === String(p.id) || (i.name === p.name && Number(i.price) === Number(p.price)));
            const activeQty = inBillItem ? (Number(inBillItem.qty) || 0) : 0;
            const isPinned = pinnedIds ? pinnedIds.includes(String(p.id)) : true;
            const showPinBadge = editMode || Boolean(q);
            const chipLabel = App.getTableDisplayName(p);

            return `
                <button type="button" class="table-effect-key ${theme}" onclick="App.quickAddProductToTable('${tableId}', '${Utils.escapeHTML(p.id)}')" title="${editMode ? (isPinned ? 'แตะเพื่อเอาออกจากแผงปุ่มคีย์' : 'แตะเพื่อปักหมุดลงแผงปุ่มคีย์') : `แตะเพื่อจด +1 ${Utils.escapeHTML(p.name)}`}">
                    ${showPinBadge ? `<span class="key-unpin-badge" onclick="event.stopPropagation(); App.togglePinTableEffectKey('${tableId}', '${Utils.escapeHTML(p.id)}')" style="background:${isPinned ? '#ef4444' : '#22c55e'};" title="${isPinned ? 'เอาออกจากปุ่มคีย์ด่วน' : 'ปักหมุดเป็นปุ่มคีย์ด่วน'}">${isPinned ? '✕' : '📌'}</span>` : ''}
                    ${activeQty > 0 ? `<span class="key-count-badge">×${activeQty}</span>` : ''}
                    <span class="key-emoji">${emoji}</span>
                    <span class="key-title">${Utils.escapeHTML(chipLabel)}</span>
                    <span class="key-price">${Utils.formatCurrency(p.price)}</span>
                </button>
            `;
        }).join('');
    },

    showTableDetailsModal: (table, bill) => {
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('table-detail-modal');
        if (!overlay || !modal) return;

        modal.classList.add('table-pad-modal');
        modal.style.maxWidth = '680px';

        const state = App._tablePadState && String(App._tablePadState.tableId) === String(table.id)
            ? App._tablePadState
            : (App._tablePadState = { tableId: table.id, expandedTimeRows: {}, calculatedRows: {}, allCalculated: false, quickSearch: '', pendingCartItems: null, editKeysMode: false, showDeliveryDetailsForm: false, showQuickBar: true, lastFlashedRowIdx: -1, lastUndoNotice: '' });

        const undoStack = App._tableUndoStacks[String(table.id)] || [];
        const undoCount = undoStack.length;
        const undoNotice = state.lastUndoNotice || '';
        const flashedIdx = Number.isInteger(state.lastFlashedRowIdx) ? state.lastFlashedRowIdx : -1;
        state.lastFlashedRowIdx = -1;
        state.lastUndoNotice = '';

        const isDelivery = Boolean(table.isDelivery || bill.deliveryTime);

        const items = (bill.items || []).map(it => {
            App.normalizeTableItemAdditions(it, bill.timestamp);
            return it;
        });
        const deletionLog = Array.isArray(bill.deletionLog) ? bill.deletionLog : [];

        const totalQty = items.reduce((sum, it) => sum + (Number(it.qty) || 0), 0);
        const billTotal = items.reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        const openedTimeStr = new Date(bill.timestamp || Date.now()).toLocaleString('th-TH', {
            dateStyle: 'short',
            timeStyle: 'short'
        });
        const sittingDurationStr = App.formatDurationText(bill.timestamp, Date.now());

        // Format datetime-local value for delivery scheduled time
        const schedDateObj = bill.deliveryTime ? new Date(bill.deliveryTime) : new Date(Date.now() + 30 * 60000);
        const pad2 = n => String(n).padStart(2, '0');
        const schedInputVal = `${schedDateObj.getFullYear()}-${pad2(schedDateObj.getMonth() + 1)}-${pad2(schedDateObj.getDate())}T${pad2(schedDateObj.getHours())}:${pad2(schedDateObj.getMinutes())}`;
        const dispatchedTimeStr = bill.dispatchedAt
            ? new Date(bill.dispatchedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' })
            : '';

        const deliveryHeaderSectionHtml = isDelivery ? `
            <div style="background:#fff7ed; border:2px solid #fb923c; border-radius:14px; padding:12px 14px; margin-bottom:12px;">
                <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:8px; margin-bottom:10px;">
                    <div style="font-size:13.5px; font-weight:800; color:#9a3412; display:flex; align-items:center; gap:6px; flex-wrap:wrap;">
                        <span>📝 เวลาสั่ง: <strong>${openedTimeStr} น.</strong></span>
                        <span>•</span>
                        ${bill.dispatchedAt
                            ? `<span style="background:#059669; color:#fff; padding:2px 8px; border-radius:99px; font-size:12px;">🚀 ออกส่งแล้วเมื่อ ${dispatchedTimeStr} น.</span>`
                            : `<span style="background:#fed7aa; color:#9a3412; padding:2px 8px; border-radius:99px; font-size:12px;">⏳ ยังไม่ออกส่ง</span>`
                        }
                    </div>
                    <div style="display:flex; gap:6px; flex-wrap:wrap;">
                        <button type="button" onclick="App.pickPastCustomerForDelivery('${bill.id}')" style="background:#0f172a; color:#fff; border:none; border-radius:8px; padding:5px 10px; font-size:12px; font-weight:700; cursor:pointer; display:flex; align-items:center; gap:4px; min-height:32px;">
                            <span class="material-symbols-rounded" style="font-size:16px;">person_search</span> ดึงลูกค้าเดิม
                        </button>
                        <button type="button" onclick="App.toggleDeliveryDispatched('${bill.id}')" style="background:${bill.dispatchedAt ? '#059669' : '#ea580c'}; color:#fff; border:none; border-radius:8px; padding:5px 11px; font-size:12.5px; font-weight:800; cursor:pointer; display:flex; align-items:center; gap:4px; min-height:32px;">
                            <span class="material-symbols-rounded" style="font-size:17px;">two_wheeler</span>
                            ${bill.dispatchedAt ? `ออกส่งแล้ว (${dispatchedTimeStr})` : 'กดบันทึกเวลาออกส่ง'}
                        </button>
                    </div>
                </div>

                <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap:8px; align-items:center;">
                    <div>
                        <label style="font-size:11.5px; font-weight:800; color:#7c2d12; display:block; margin-bottom:2px;">👤 ชื่อลูกค้า / เบอร์โทร</label>
                        <input id="dp-customer-name" type="text" value="${Utils.escapeHTML(bill.note || '')}" placeholder="เช่น คุณเอ 0812345678"
                            onchange="App.saveDeliveryDetailsFromPad('${bill.id}')"
                            style="width:100%; padding:7px 10px; font-size:14px; font-weight:700; border:1px solid #fdba74; border-radius:8px; background:#fff; box-sizing:border-box;">
                    </div>
                    <div>
                        <label style="font-size:11.5px; font-weight:800; color:#7c2d12; display:block; margin-bottom:2px;">⏰ เวลานัดส่ง / นัดรับ</label>
                        <input id="dp-scheduled-dt" type="datetime-local" value="${schedInputVal}"
                            onchange="App.saveDeliveryDetailsFromPad('${bill.id}')"
                            style="width:100%; padding:7px 10px; font-size:13.5px; font-weight:700; border:1px solid #fdba74; border-radius:8px; background:#fff; box-sizing:border-box;">
                    </div>
                </div>

                <div style="margin-top:8px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
                    <button type="button" onclick="App.toggleDeliveryInfoForm('${bill.id}')" style="background:#ffedd5; color:#9a3412; border:1px solid #fdba74; border-radius:8px; padding:4px 10px; font-size:12px; font-weight:800; cursor:pointer; display:flex; align-items:center; gap:4px; min-height:30px;">
                        <span class="material-symbols-rounded" style="font-size:16px;">location_on</span>
                        ${state.showDeliveryDetailsForm ? '▲ ซ่อนที่อยู่ / แผนที่ / รูปสถานที่' : `▼ ระบุที่อยู่จัดส่ง / แผนที่ / รูปสถานที่ ${bill.deliveryDetails?.address ? '(มีที่อยู่แล้ว ✓)' : ''}`}
                    </button>
                    <button type="button" onclick="App.shareDeliveryBill('${bill.id}')" style="background:#0284c7; color:#fff; border:none; border-radius:8px; padding:4px 10px; font-size:12px; font-weight:700; cursor:pointer; display:flex; align-items:center; gap:4px; min-height:30px;">
                        <span class="material-symbols-rounded" style="font-size:15px;">share</span> แชร์ข้อมูลส่งไรเดอร์
                    </button>
                </div>

                ${state.showDeliveryDetailsForm ? `
                    <div style="margin-top:10px; padding-top:10px; border-top:1px dashed #fdba74; display:flex; flex-direction:column; gap:8px;">
                        <div>
                            <label style="font-size:12px; font-weight:800; color:#7c2d12; display:block; margin-bottom:3px;">📍 ที่อยู่จัดส่ง / จุดสังเกต</label>
                            <div style="display:flex; gap:6px;">
                                <textarea id="dp-address" rows="2" placeholder="บ้านเลขที่, ซอย, จุดสังเกต..."
                                    onchange="App.saveDeliveryDetailsFromPad('${bill.id}')"
                                    style="flex:1; padding:7px 9px; font-size:13.5px; border:1px solid #fdba74; border-radius:8px; box-sizing:border-box;">${Utils.escapeHTML(bill.deliveryDetails?.address || '')}</textarea>
                                <button type="button" class="secondary-btn" onclick="const a=document.getElementById('dp-address').value; if(a) window.open('https://www.google.com/maps/search/?api=1&query='+encodeURIComponent(a),'_blank')" style="padding:6px 10px; font-size:11.5px; background:#ecfdf5; color:#047857; border:1px solid #6ee7b7; display:flex; flex-direction:column; align-items:center; justify-content:center;">
                                    <span class="material-symbols-rounded" style="font-size:18px;">search</span>ค้นพิกัด
                                </button>
                            </div>
                        </div>
                        <div style="display:grid; grid-template-columns: 1fr auto; gap:8px; align-items:center;">
                            <div style="display:flex; gap:5px;">
                                <input id="dp-map" type="url" value="${Utils.escapeHTML(bill.deliveryDetails?.map || '')}" placeholder="ลิงก์ Google Map (https://maps...)"
                                    onchange="App.saveDeliveryDetailsFromPad('${bill.id}')"
                                    style="flex:1; padding:7px 9px; font-size:13px; border:1px solid #fdba74; border-radius:8px; box-sizing:border-box;">
                                ${bill.deliveryDetails?.map ? `<button type="button" class="secondary-btn" onclick="window.open('${Utils.escapeHTML(bill.deliveryDetails.map)}','_blank')" style="padding:0 10px;"><span class="material-symbols-rounded" style="font-size:18px;">map</span></button>` : ''}
                            </div>
                            <div>
                                <input type="file" id="dp-image-input" accept="image/*" style="display:none;" onchange="App.uploadDeliveryPadImage('${bill.id}', this)">
                                <button type="button" class="secondary-btn" onclick="document.getElementById('dp-image-input').click()" style="padding:6px 10px; font-size:12px; display:flex; align-items:center; gap:4px;">
                                    <span class="material-symbols-rounded" style="font-size:16px;">add_a_photo</span>
                                    ${bill.deliveryDetails?.image ? 'เปลี่ยนรูปสถานที่ ✓' : 'แนบรูปสถานที่'}
                                </button>
                            </div>
                        </div>
                    </div>
                ` : ''}
            </div>
        ` : '';

        const pendingBannerHtml = (state.pendingCartItems && state.pendingCartItems.length > 0) ? `
            <div class="table-pending-banner">
                <div style="font-weight:800; color:#065f46; font-size:16px; margin-bottom:6px; display:flex; align-items:center; gap:6px;">
                    <span class="material-symbols-rounded">playlist_add_check</span>
                    ตรวจทานก่อนเพิ่มเข้า "${Utils.escapeHTML(bill.note || table.name)}"
                </div>
                <div style="font-size:14px; color:#047857; margin-bottom:10px;">
                    รายการที่คุณเลือกมาจากหน้าขาย:
                    <strong>${state.pendingCartItems.map(c => `${Utils.escapeHTML(c.name)} (+${c.qty})`).join(', ')}</strong>
                </div>
                <div style="display:flex; gap:8px; flex-wrap:wrap;">
                    <button type="button" class="primary-btn" style="flex:2; background:#059669;" onclick="App.confirmPendingCartToTable('${table.id}')">
                        ✅ ยืนยันจดเพิ่มลงบิลนี้
                    </button>
                    <button type="button" class="secondary-btn" style="flex:1;" onclick="App.discardPendingCartForTable('${table.id}')">
                        ไม่เพิ่ม
                    </button>
                </div>
            </div>
        ` : '';

        const rowsHtml = items.length > 0 ? items.map((item, idx) => {
            const tallyExpr = App.formatTableTallyExpression(item);
            const isTimeExpanded = !!state.expandedTimeRows[idx];
            const isCalcShown = !!state.calculatedRows[idx] || !!state.allCalculated;
            const lineTotal = App.calcItemTotal(item);
            const unitLabel = item.unitLabel || item.unit || 'ชิ้น';
            const deletedEntriesCount = item.additions.filter(e => e.deleted).length;

            const timeLogHtml = isTimeExpanded ? `
                <div class="tally-time-log">
                    <div style="font-weight:800; color:#0f172a; margin-bottom:6px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:4px;">
                        <span>🕒 ประวัติการสั่งเพิ่ม / ลบ (${Utils.escapeHTML(item.name)})</span>
                        <span style="font-size:12px; color:#64748b;">คงเหลือ ${item.qty} ${Utils.escapeHTML(unitLabel)}${deletedEntriesCount > 0 ? ` • ลบไป ${deletedEntriesCount} ครั้ง` : ''}</span>
                    </div>
                    ${item.additions.map((entry, aIdx) => {
                        const dtStr = new Date(entry.at || bill.timestamp || Date.now()).toLocaleString('th-TH', {
                            day: '2-digit', month: '2-digit', year: '2-digit',
                            hour: '2-digit', minute: '2-digit', second: '2-digit'
                        });
                        if (entry.deleted) {
                            const delStr = new Date(entry.deletedAt || Date.now()).toLocaleString('th-TH', {
                                day: '2-digit', month: '2-digit', year: '2-digit',
                                hour: '2-digit', minute: '2-digit', second: '2-digit'
                            });
                            return `
                                <div class="tally-time-entry" style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; background:#fff1f2; border-radius:6px; padding:6px 8px; margin:3px 0; border:1px dashed #fda4af;">
                                    <span style="color:#9f1239;">
                                        ครั้งที่ ${aIdx + 1}: <s style="color:#be123c; font-weight:800;">+${entry.qty} ${Utils.escapeHTML(entry.unit || unitLabel)}</s>
                                        <span style="background:#e11d48; color:#fff; font-size:11px; padding:1px 6px; border-radius:4px; margin-left:4px; font-weight:700;">ลบแล้ว</span>
                                    </span>
                                    <span style="display:flex; flex-direction:column; align-items:flex-end; font-size:11px; line-height:1.35; margin-left:auto;">
                                        <span style="color:#64748b;">📅 สั่งเมื่อ: ${dtStr} น.</span>
                                        <span style="color:#be123c; font-weight:700;">🗑️ ลบเมื่อ: ${delStr} น.</span>
                                    </span>
                                </div>
                            `;
                        }
                        return `
                            <div class="tally-time-entry" style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap;">
                                <span>ครั้งที่ ${aIdx + 1}: <strong style="color:#15803d;">+${entry.qty} ${Utils.escapeHTML(entry.unit || unitLabel)}</strong></span>
                                <span style="display:inline-flex; align-items:center; gap:8px; margin-left:auto;">
                                    <small style="color:#475569; white-space:nowrap;">📅 ${dtStr} น.</small>
                                    <button type="button" onclick="App.removeTableAdditionEntry('${table.id}', ${idx}, ${aIdx})" style="background:#fee2e2; color:#b91c1c; border:1px solid #fecaca; border-radius:6px; padding:3px 9px; font-size:12px; font-weight:800; cursor:pointer; white-space:nowrap; flex-shrink:0; min-height:28px;" title="ลบรายการรอบนี้ (มีถามยืนยันก่อน)">ลบ</button>
                                </span>
                            </div>
                        `;
                    }).join('')}
                </div>
            ` : '';

            const isFlashed = flashedIdx === idx;
            const dispName = App.getTableDisplayName(item);
            const { emoji } = App._getTableEffectKeyVisual(item.name, item.group, idx);
            const stockProd = (App.state.products || []).find(p => String(p.id) === String(item.id));
            const thumbSrc = item.image || (stockProd && stockProd.image) || '';
            const plusVisualHtml = thumbSrc
                ? `<img src="${thumbSrc}" class="tally-plus-thumb" alt=""><span class="tally-plus-label">+1</span>`
                : `<span class="tally-plus-emoji">${emoji}</span><span class="tally-plus-label">+1</span>`;
            return `
                <div class="tally-row tally-row-card ${isFlashed ? 'tally-flash-added' : ''}" data-row-idx="${idx}">
                    <div class="tally-compact-line">
                        <button type="button" class="tally-quick-plus" data-no-row-tap="1" onclick="App.addTableItemQty('${table.id}', ${idx}, 1, false)" title="กดเพื่อ +1 ${Utils.escapeHTML(dispName)}">${plusVisualHtml}</button>
                        <div class="tally-item-meta">
                            <div class="tally-item-title-compact">
                                <span>${Utils.escapeHTML(dispName)}</span>
                            </div>
                            <div class="tally-item-sub">
                                <span class="tally-unit-price">@${Utils.formatCurrency(item.price)}/${Utils.escapeHTML(unitLabel)}</span>
                                <span class="tally-inline-calc">• ${item.qty} ${Utils.escapeHTML(unitLabel)} = <strong>${Utils.formatCurrency(lineTotal)}</strong></span>
                            </div>
                        </div>
                        <button type="button" class="tally-expr-btn tally-expr-compact" data-no-row-tap="1" onclick="App.toggleTableRowTimeLog('${table.id}', ${idx})" title="แตะเพื่อดูประวัติเวลาที่สั่งเพิ่มและเวลาที่ลบ">
                            <span class="tally-expr-text">${Utils.escapeHTML(tallyExpr)}</span>
                            <span class="material-symbols-rounded" style="font-size:15px; color:#92400e;">schedule</span>
                        </button>
                    </div>
                    ${timeLogHtml}
                </div>
            `;
        }).join('') : `
            <div style="text-align:center; padding:26px 12px; color:#78716c;">
                <span class="material-symbols-rounded" style="font-size:40px; opacity:0.5; display:block; margin-bottom:6px;">edit_note</span>
                ยังไม่มีรายการจดในบิลนี้<br>
                <small>แตะปุ่มคีย์ด่วนด้านบน หรือพิมพ์จดรายการด่วนได้เลยครับ</small>
            </div>
        `;

        const deletionLogHtml = deletionLog.length > 0 ? `
            <div style="margin-bottom:12px;">
                <button type="button" onclick="App.toggleTableDeletionLog('${table.id}')" style="width:100%; background:#fff1f2; border:1.5px dashed #f43f5e; border-radius:10px; padding:8px 12px; font-size:13px; font-weight:800; color:#9f1239; display:flex; justify-content:space-between; align-items:center; cursor:pointer;">
                    <span>🗑️ ประวัติการลบรายการในบิลนี้ (${deletionLog.length} ครั้ง)</span>
                    <span class="material-symbols-rounded" style="font-size:20px;">${state.showDeletionLog ? 'expand_less' : 'expand_more'}</span>
                </button>
                ${state.showDeletionLog ? `
                    <div style="background:#fff1f2; border:1.5px dashed #f43f5e; border-top:none; border-radius:0 0 10px 10px; padding:8px 10px; display:flex; flex-direction:column; gap:6px; max-height:180px; overflow-y:auto;">
                        ${deletionLog.slice().reverse().map((d) => {
                            const addStr = new Date(d.addedAt || bill.timestamp || Date.now()).toLocaleString('th-TH', {
                                day: '2-digit', month: '2-digit', year: '2-digit',
                                hour: '2-digit', minute: '2-digit', second: '2-digit'
                            });
                            const delStr = new Date(d.deletedAt || Date.now()).toLocaleString('th-TH', {
                                day: '2-digit', month: '2-digit', year: '2-digit',
                                hour: '2-digit', minute: '2-digit', second: '2-digit'
                            });
                            return `
                                <div style="background:#fff; border:1px solid #fecdd3; border-radius:8px; padding:6px 10px; font-size:12px; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px;">
                                    <div>
                                        <strong style="color:#be123c;">${Utils.escapeHTML(d.itemName)}</strong>
                                        <span style="color:#475569;">(ครั้งที่ ${d.additionOrder || '-'})</span>
                                        <span style="background:#fee2e2; color:#b91c1c; font-weight:800; padding:1px 6px; border-radius:4px; margin-left:4px;">−${d.qty} ${Utils.escapeHTML(d.unit || 'ชิ้น')}</span>
                                    </div>
                                    <div style="font-size:11px; color:#64748b; text-align:right; margin-left:auto;">
                                        <div>📅 สั่งเมื่อ: ${addStr} น.</div>
                                        <div style="color:#be123c; font-weight:700;">🗑️ ลบเมื่อ: ${delStr} น.</div>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                ` : ''}
            </div>
        ` : '';

        modal.innerHTML = `
            <div class="table-pad-header">
                <div class="table-pad-title-wrap">
                    <div style="font-size:11.5px; font-weight:700; color:#78716c; display:flex; align-items:center; gap:5px; flex-wrap:wrap;">
                        <span>${isDelivery ? '🛵 ออเดอร์ส่ง' : `📝 ${Utils.escapeHTML(table.name)}`}</span>
                        <span>• ${isDelivery ? `สั่ง ${openedTimeStr}` : `🟢 ${openedTimeStr} (${sittingDurationStr})`}</span>
                    </div>
                    ${!isDelivery ? `
                        <input type="text" class="table-pad-name-input" value="${Utils.escapeHTML(bill.note || table.name)}"
                            placeholder="ตั้งชื่อโต๊ะ / ลูกค้า เช่น โต๊ะภูผา"
                            onchange="App.saveTablePadNote('${table.id}', this.value)">
                    ` : `
                        <div style="font-size:18px; font-weight:900; color:#9a3412;">${Utils.escapeHTML(bill.note || 'ลูกค้าสั่งส่ง')}</div>
                    `}
                </div>
                <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;">
                    <button type="button" class="tally-undo-btn ${undoCount > 0 ? 'active' : ''}" onclick="App.undoTableAction('${table.id}')" ${undoCount === 0 ? 'disabled' : ''} title="ย้อนกลับรายการล่าสุดของโต๊ะนี้">
                        <span class="material-symbols-rounded" style="font-size:18px;">undo</span>
                        <span>ย้อนกลับ</span>
                        ${undoCount > 0 ? `<span class="tally-undo-badge">${undoCount}</span>` : ''}
                    </button>
                    <button class="icon-btn" onclick="App.closeModals()" title="ปิดหน้าต่าง" style="background:#fff; border:1px solid #d4c5a9; border-radius:50%; width:36px; height:36px;">
                        <span class="material-symbols-rounded" style="font-size:20px;">close</span>
                    </button>
                </div>
            </div>

            <div class="table-pad-body">
                ${undoNotice ? `
                    <div class="tally-undo-toast">
                        <span class="material-symbols-rounded" style="font-size:16px;">history</span>
                        <span>${Utils.escapeHTML(undoNotice)}</span>
                    </div>
                ` : ''}
                ${pendingBannerHtml}
                ${deliveryHeaderSectionHtml}

                <!-- Collapsible Toggle for Quick-Add Soundboard -->
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:${state.showQuickBar ? '8px' : '10px'};">
                    <button type="button" class="tally-quick-toggle-btn ${state.showQuickBar ? 'open' : ''}" onclick="App.toggleTableQuickBar('${table.id}')">
                        <span class="material-symbols-rounded" style="font-size:18px;">${state.showQuickBar ? 'expand_less' : 'add_circle'}</span>
                        <span>${state.showQuickBar ? 'ซ่อนแผงปุ่มคีย์ด่วน' : 'เพิ่มรายการใหม่ / ปุ่มคีย์ด่วน'}</span>
                    </button>
                </div>

                <!-- Soundboard / Effect Key Pad for Table & Delivery Products -->
                ${state.showQuickBar ? `
                <div class="table-quick-bar">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; flex-wrap:wrap;">
                        <span style="font-size:13px; font-weight:800; color:#f8fafc; display:flex; align-items:center; gap:5px;">
                            🎛️ ปุ่มคีย์ด่วน (${isDelivery ? 'ออเดอร์ส่ง' : 'ประจำโต๊ะ'})
                            <small style="font-weight:600; color:#94a3b8; font-size:11px;">(กดเพื่อ +1)</small>
                        </span>
                        <div style="display:flex; align-items:center; gap:5px; flex:1; justify-content:flex-end;">
                            <input type="search" value="${Utils.escapeHTML(state.quickSearch || '')}"
                                placeholder="🔍 ค้นหาปุ่มสินค้า..."
                                oninput="App.filterTableQuickProducts('${table.id}', this.value)"
                                style="padding:5px 9px; font-size:12.5px; border:1px solid #475569; background:#0f172a; color:#f8fafc; border-radius:8px; width:135px; min-height:32px;">
                            <button type="button" onclick="App.toggleTableKeyEditMode('${table.id}')"
                                style="background:${state.editKeysMode ? '#f59e0b' : '#334155'}; color:${state.editKeysMode ? '#0f172a' : '#e2e8f0'}; border:1px solid #475569; border-radius:8px; padding:4px 8px; font-size:11.5px; font-weight:800; min-height:32px; cursor:pointer; white-space:nowrap;">
                                ${state.editKeysMode ? '✅ เสร็จสิ้น' : '⚙️ จัดปุ่ม'}
                            </button>
                            ${state.editKeysMode ? `
                                <button type="button" onclick="App.resetTableEffectKeys('${table.id}')"
                                    style="background:#475569; color:#f8fafc; border:none; border-radius:8px; padding:4px 7px; font-size:11px; font-weight:700; min-height:32px; cursor:pointer; white-space:nowrap;">
                                    ↺ รีเซ็ต
                                </button>
                            ` : ''}
                        </div>
                    </div>
                    ${state.editKeysMode ? `
                        <div style="margin-top:6px; background:rgba(245,158,11,0.18); border:1px dashed #fbbf24; color:#fde68a; border-radius:8px; padding:5px 8px; font-size:11.5px;">
                            💡 แตะปุ่มที่มี <strong>✕</strong> เพื่อเอาออกจากแผง หรือพิมพ์ค้นหาสินค้าแล้วแตะ <strong>📌</strong> เพื่อปักหมุดเป็นปุ่มคีย์ประจำร้าน
                        </div>
                    ` : ''}

                    <div id="tp-quick-chips-container" class="table-quick-chips ${items.length >= 4 ? 'pad-compact-1' : (items.length >= 2 ? 'pad-compact-2' : '')}">
                        ${App._renderTableQuickChipsHtml(table.id, state.quickSearch, bill)}
                    </div>

                    <!-- Custom Handwritten Quick Line -->
                    <div style="margin-top:10px; padding-top:8px; border-top:1px dashed #334155; display:grid; grid-template-columns: 1.9fr 0.7fr 0.9fr 1fr auto auto; gap:4px; align-items:center;">
                        <input id="tp-custom-name" type="text" placeholder="เขียนชื่อ เช่น เหล้า/น้ำแข็ง" style="padding:6px 8px; font-size:12.5px; border:1px solid #475569; background:#fff; color:#0f172a; border-radius:8px; width:100%; box-sizing:border-box; min-height:36px;">
                        <input id="tp-custom-qty" type="number" min="1" value="1" placeholder="จำนวน" style="padding:6px 4px; font-size:12.5px; border:1px solid #475569; background:#fff; color:#0f172a; border-radius:8px; width:100%; box-sizing:border-box; text-align:center; min-height:36px;">
                        <input id="tp-custom-unit" type="text" placeholder="กลม/ขวด" style="padding:6px 6px; font-size:12.5px; border:1px solid #475569; background:#fff; color:#0f172a; border-radius:8px; width:100%; box-sizing:border-box; min-height:36px;">
                        <input id="tp-custom-price" type="number" min="0" step="1" placeholder="ราคา " style="padding:6px 6px; font-size:12.5px; border:1px solid #475569; background:#fff; color:#0f172a; border-radius:8px; width:100%; box-sizing:border-box; min-height:36px;">
                        <button type="button" class="primary-btn" onclick="App.addCustomHandwrittenItemToTable('${table.id}', false)" style="padding:6px 9px; font-size:12.5px; white-space:nowrap; min-height:36px;">+ จด</button>
                        <button type="button" onclick="App.addCustomHandwrittenItemToTable('${table.id}', true)" style="padding:6px 7px; font-size:11.5px; font-weight:800; background:#f59e0b; color:#0f172a; border-radius:8px; white-space:nowrap; min-height:36px;" title="จดลงบิลและสร้างเป็นปุ่มคีย์ด่วนถาวร">+ปุ่มคีย์</button>
                    </div>
                </div>
                ` : ''}

                <!-- Handwritten Bill Sheet -->
                <div class="tally-sheet-hint">
                    <span>👆 กดปุ่ม <strong>+1</strong> เพื่อบวก</span>
                    <span>•</span>
                    <span>👇 กดค้างที่แถว = <strong>แก้ไข / ลบ</strong></span>
                </div>

                <div class="handwritten-sheet">
                    ${rowsHtml}
                </div>

                ${deletionLogHtml}

                <!-- Total Bar -->
                <div style="background:#fef3c7; border:2px solid #f59e0b; border-radius:12px; padding:12px 16px; display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
                    <div>
                        <div id="tp-total-qty-text" style="font-size:13px; color:#92400e; font-weight:700;">รวมทั้งหมด (${items.length} รายการ • ${totalQty} ชิ้น)</div>
                        <div style="font-size:18px; font-weight:900; color:#78350f;">${isDelivery ? 'ยอดรวมออเดอร์ส่งนี้' : 'ยอดรวมโต๊ะนี้'}</div>
                    </div>
                    <div id="tp-total-amount-text" style="font-size:30px; font-weight:900; color:#b45309;">
                        ${Utils.formatCurrency(billTotal)}
                    </div>
                </div>

                <!-- Action Buttons -->
                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; margin-bottom:8px;">
                    <button type="button" class="primary-btn" onclick="App.openSplitTableBillModal('${table.id}')" style="background:#7c3aed; display:flex; align-items:center; justify-content:center; gap:5px; padding:11px 8px; font-size:14px; font-weight:800;">
                        <span class="material-symbols-rounded" style="font-size:19px;">call_split</span> แยกจ่ายตามสั่ง
                    </button>
                    <button type="button" class="primary-btn" onclick="App.checkoutTableDirectly('${table.id}')" style="background:#0284c7; display:flex; align-items:center; justify-content:center; gap:5px; padding:11px 8px; font-size:14px; font-weight:800;">
                        <span class="material-symbols-rounded" style="font-size:19px;">payments</span> ${isDelivery ? 'รับเงิน / ปิดบิล' : 'เช็คบิลปิดโต๊ะ'}
                    </button>
                </div>

                <div style="display:flex; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
                    <button type="button" class="primary-btn" onclick="App.showTableReceiptModal('${table.id}')" style="flex:1; background:#15803d; display:flex; align-items:center; justify-content:center; gap:5px; padding:10px; font-size:13.5px;">
                        <span class="material-symbols-rounded" style="font-size:18px;">receipt_long</span> ใบเสร็จ / พิมพ์-รูปภาพ
                    </button>
                </div>

                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px;">
                    <button type="button" class="secondary-btn" onclick="App.openTableDeliveryHistoryModal('${isDelivery ? 'delivery' : 'table'}', 'all')" style="display:flex; align-items:center; justify-content:center; gap:5px; font-size:13px; color:#0f172a; border-color:#cbd5e1;">
                        <span class="material-symbols-rounded" style="font-size:18px;">history</span> ประวัติบิล
                    </button>
                    <button type="button" class="secondary-btn" onclick="${isDelivery ? `App.cancelDeliveryBill('${bill.id}')` : `App.cancelTableBill('${table.id}')`}" style="color:#c62828; border-color:#ef9a9a; display:flex; align-items:center; justify-content:center; gap:4px; font-size:13px;">
                        <span class="material-symbols-rounded" style="font-size:18px;">delete</span> ${isDelivery ? 'ยกเลิก' : 'ล้างบิล'}
                    </button>
                </div>
            </div>
        `;

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
        App._bindTableRowInteractions(modal, table.id);
    },

    showTableReceiptModal: (tableId) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill, isDelivery } = session;
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('table-detail-modal');
        if (!overlay || !modal) return;

        const settings = DB.getSettings();
        const items = (bill.items || []).map(it => {
            App.normalizeTableItemAdditions(it, bill.timestamp);
            return it;
        });
        const billTotal = items.reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        const openedStr = new Date(bill.timestamp || Date.now()).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
        const nowStr = new Date().toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
        const tableTitle = bill.note || table.name;
        const schedStr = bill.deliveryTime ? new Date(bill.deliveryTime).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : '';
        const dispStr = bill.dispatchedAt ? new Date(bill.dispatchedAt).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : '';

        modal.innerHTML = `
            <div class="table-pad-header">
                <div style="font-size:18px; font-weight:800; color:#1e293b; display:flex; align-items:center; gap:6px;">
                    <span class="material-symbols-rounded">receipt_long</span>
                    ใบเสร็จสรุปออเดอร์ — ${Utils.escapeHTML(tableTitle)}
                </div>
                <button class="icon-btn" onclick="App._reopenPadFromReceipt('${table.id}')" title="กลับหน้ากระดานจดบิล">
                    <span class="material-symbols-rounded">arrow_back</span>
                </button>
            </div>

            <div class="table-pad-body">
                <div id="table-receipt-preview-card" class="table-receipt-sheet">
                    <div style="text-align:center; border-bottom:1.5px dashed #94a3b8; padding-bottom:10px; margin-bottom:10px;">
                        <div style="font-size:20px; font-weight:900;">${Utils.escapeHTML(settings.storeName || 'ร้านค้า')}</div>
                        ${settings.phone ? `<div style="font-size:13px; color:#475569;">โทร: ${Utils.escapeHTML(settings.phone)}</div>` : ''}
                        <div onclick="App.editTableName('${table.id}', '${Utils.escapeHTML(tableTitle)}').then(() => App.showTableReceiptModal('${table.id}'))" style="font-size:22px; font-weight:900; color:#b45309; margin-top:6px; cursor:pointer;" title="แตะเพื่อแก้ชื่อโต๊ะ/ลูกค้า">${isDelivery ? '🛵' : '📝'} ${Utils.escapeHTML(tableTitle)} <span style="font-size:14px; color:#94a3b8;">✏️</span></div>
                        <div style="font-size:12px; color:#64748b; margin-top:2px;">เลขบิล: ${Utils.escapeHTML(bill.id)}</div>
                        ${isDelivery ? `
                            <div style="font-size:12px; color:#334155; margin-top:4px; background:#fff7ed; padding:6px 8px; border-radius:8px; text-align:left;">
                                <div>📝 เวลาสั่ง: <strong>${openedStr} น.</strong> ${schedStr ? `• ⏰ นัดส่ง: <strong>${schedStr} น.</strong>` : ''}</div>
                                ${dispStr ? `<div>🚀 เวลาออกส่ง: <strong>${dispStr} น.</strong></div>` : ''}
                                ${bill.deliveryDetails?.address ? `<div>📍 ที่อยู่: ${Utils.escapeHTML(bill.deliveryDetails.address)}</div>` : ''}
                            </div>
                        ` : `
                            <div style="font-size:12px; color:#475569; margin-top:3px;">🟢 เริ่มเปิดโต๊ะ: ${openedStr} น. • 🏁 สรุปบิล: ${nowStr} น.</div>
                        `}
                    </div>

                    <div style="display:flex; flex-direction:column; gap:8px; margin-bottom:12px;">
                        ${items.map((item, idx) => {
                            const expr = App.formatTableTallyExpression(item);
                            const lineTotal = App.calcItemTotal(item);
                            const unitLabel = item.unitLabel || item.unit || 'ชิ้น';
                            const dispName = App.getTableDisplayName(item);
                            return `
                                <div onclick="App.openTableRowActionSheet('${table.id}', ${idx})" style="border-bottom:1px dotted #e2e8f0; padding:6px 4px; cursor:pointer; border-radius:6px;" title="แตะเพื่อแก้ไขจำนวน / ราคา / ชื่อ / ลบรายการนี้">
                                    <div style="display:flex; justify-content:space-between; align-items:center; font-weight:800; font-size:15px; gap:6px;">
                                        <span>${Utils.escapeHTML(dispName)} <span style="font-size:11px; color:#94a3b8; font-weight:600;">✏️</span></span>
                                        <span>${Utils.formatCurrency(lineTotal)}</span>
                                    </div>
                                    <div style="display:flex; justify-content:space-between; font-size:13px; color:#475569; margin-top:2px;">
                                        <span>รอยจด: <strong>${Utils.escapeHTML(expr)}</strong></span>
                                        <span>รวม ${item.qty} ${Utils.escapeHTML(unitLabel)} × ${Utils.formatCurrency(item.price)}</span>
                                    </div>
                                </div>
                            `;
                        }).join('') || '<div style="text-align:center; color:#94a3b8; padding:16px;">ไม่มีรายการ</div>'}
                    </div>

                    <div style="border-top:2px solid #0f172a; padding-top:10px; display:flex; justify-content:space-between; align-items:center; font-size:22px; font-weight:900;">
                        <span>ยอดรวมสุทธิ</span>
                        <span style="color:#15803d;">${Utils.formatCurrency(billTotal)}</span>
                    </div>

                    ${settings.qrCode ? `
                        <div style="text-align:center; margin-top:12px; padding-top:10px; border-top:1px dashed #cbd5e1;">
                            <img src="${settings.qrCode}" style="max-width:150px; max-height:150px; object-fit:contain;" alt="QR PromptPay">
                            <div style="font-size:12px; color:#475569;">สแกน QR เพื่อชำระเงิน</div>
                        </div>
                    ` : ''}
                </div>

                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px; margin-bottom:10px;">
                    <button type="button" class="primary-btn" onclick="App.printTableOrderReceipt('${table.id}')" style="background:#0f172a; display:flex; align-items:center; justify-content:center; gap:6px; padding:12px;">
                        <span class="material-symbols-rounded">print</span> พิมพ์ใบออเดอร์/บิล
                    </button>
                    <button type="button" class="primary-btn" onclick="App.exportTableReceiptImage('${table.id}')" style="background:#7c3aed; display:flex; align-items:center; justify-content:center; gap:6px; padding:12px;">
                        <span class="material-symbols-rounded">image</span> บันทึก/แชร์เป็นภาพ
                    </button>
                </div>

                <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px;">
                    <button type="button" class="secondary-btn" onclick="App._reopenPadFromReceipt('${table.id}')" style="display:flex; align-items:center; justify-content:center; gap:5px;">
                        <span class="material-symbols-rounded">edit_note</span> กลับไปจดเพิ่ม
                    </button>
                    <button type="button" class="primary-btn" onclick="App.checkoutTableDirectly('${table.id}')" style="background:#16a34a; display:flex; align-items:center; justify-content:center; gap:5px;">
                        <span class="material-symbols-rounded">payments</span> รับชำระเงิน (เช็คบิล)
                    </button>
                </div>
            </div>
        `;
    },

    _reopenPadFromReceipt: (sessionKey) => {
        const session = App._ensureTableBillSession(sessionKey);
        if (session) App.showTableDetailsModal(session.table, session.bill);
    },

    printTableOrderReceipt: (tableId) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const items = (bill.items || []).map(it => {
            App.normalizeTableItemAdditions(it, bill.timestamp);
            const expr = App.formatTableTallyExpression(it);
            return {
                ...it,
                name: it.additions.filter(e => !e.deleted).length > 1 ? `${it.name} (${expr})` : it.name
            };
        });
        const total = items.reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        App.printReceipt({
            billId: `${bill.id} (${bill.note || table.name})`,
            date: new Date().toISOString(),
            items,
            total,
            received: total,
            change: 0
        });
    },

    exportTableReceiptImage: async (tableId) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill, isDelivery } = session;
        const settings = DB.getSettings();
        const items = (bill.items || []).map(it => {
            App.normalizeTableItemAdditions(it, bill.timestamp);
            return it;
        });
        const billTotal = items.reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        const tableTitle = bill.note || table.name;
        const openedStr = new Date(bill.timestamp || Date.now()).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
        const nowStr = new Date().toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });

        const width = 640;
        const rowHeight = 66;
        const extraDeliveryHeight = isDelivery ? 46 : 0;
        const headerHeight = 195 + extraDeliveryHeight;
        const footerHeight = 120;
        const height = headerHeight + Math.max(1, items.length) * rowHeight + footerHeight;

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');

        ctx.fillStyle = '#fffdf7';
        ctx.fillRect(0, 0, width, height);
        ctx.strokeStyle = '#d4c5a9';
        ctx.lineWidth = 4;
        ctx.strokeRect(10, 10, width - 20, height - 20);

        ctx.fillStyle = '#0f172a';
        ctx.textAlign = 'center';
        ctx.font = 'bold 28px sans-serif';
        ctx.fillText(settings.storeName || 'ใบสรุปรายการ', width / 2, 54);

        ctx.fillStyle = '#b45309';
        ctx.font = 'bold 31px sans-serif';
        ctx.fillText(`${isDelivery ? 'ออเดอร์ส่ง' : 'โต๊ะ'}: ${tableTitle}`, width / 2, 98);

        ctx.fillStyle = '#475569';
        ctx.font = '17px sans-serif';
        ctx.fillText(`เริ่ม: ${openedStr} น. • สรุปบิล: ${nowStr} น.`, width / 2, 132);

        if (isDelivery) {
            const addr = bill.deliveryDetails?.address ? `ที่อยู่: ${bill.deliveryDetails.address.slice(0, 48)}` : `เลขบิล: ${bill.id}`;
            ctx.fillStyle = '#9a3412';
            ctx.font = 'bold 17px sans-serif';
            ctx.fillText(addr, width / 2, 162);
        }

        const dividerY = 165 + extraDeliveryHeight;
        ctx.beginPath();
        ctx.setLineDash([8, 6]);
        ctx.moveTo(30, dividerY);
        ctx.lineTo(width - 30, dividerY);
        ctx.strokeStyle = '#94a3b8';
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.setLineDash([]);

        let y = dividerY + 40;
        items.forEach((item, idx) => {
            const expr = App.formatTableTallyExpression(item);
            const lineTotal = App.calcItemTotal(item);
            const unitLabel = item.unitLabel || item.unit || 'ชิ้น';

            ctx.textAlign = 'left';
            ctx.fillStyle = '#0f172a';
            ctx.font = 'bold 22px sans-serif';
            ctx.fillText(`${idx + 1}. ${item.name}`, 34, y);

            ctx.textAlign = 'right';
            ctx.fillStyle = '#0f172a';
            ctx.font = 'bold 22px sans-serif';
            ctx.fillText(`${Utils.formatCurrency(lineTotal)}`, width - 34, y);

            ctx.textAlign = 'left';
            ctx.fillStyle = '#b45309';
            ctx.font = 'bold 19px sans-serif';
            ctx.fillText(`   จด: ${expr}`, 34, y + 28);

            ctx.textAlign = 'right';
            ctx.fillStyle = '#475569';
            ctx.font = '18px sans-serif';
            ctx.fillText(`รวม ${item.qty} ${unitLabel} × ${Utils.formatCurrency(item.price)}`, width - 34, y + 28);

            y += rowHeight;
        });

        ctx.beginPath();
        ctx.moveTo(30, y - 16);
        ctx.lineTo(width - 30, y - 16);
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = 3;
        ctx.stroke();

        ctx.textAlign = 'left';
        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 28px sans-serif';
        ctx.fillText('ยอดรวมสุทธิ', 34, y + 28);

        ctx.textAlign = 'right';
        ctx.fillStyle = '#15803d';
        ctx.font = 'bold 32px sans-serif';
        ctx.fillText(`${Utils.formatCurrency(billTotal)}`, width - 34, y + 28);

        canvas.toBlob(async (blob) => {
            if (!blob) return;
            const fileName = `bill-${tableTitle.replace(/\s+/g, '_')}-${Date.now()}.png`;
            const file = new File([blob], fileName, { type: 'image/png' });
            if (navigator.canShare && navigator.canShare({ files: [file] })) {
                try {
                    await navigator.share({
                        title: `บิล ${tableTitle}`,
                        text: `สรุปยอด ${tableTitle}: ${Utils.formatCurrency(billTotal)}`,
                        files: [file]
                    });
                    return;
                } catch (_) {}
            }
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            a.remove();
            setTimeout(() => URL.revokeObjectURL(url), 3000);
        }, 'image/png');
    },

    loadTableAndGoToPos: async (tableId) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { bill } = session;

        if (!await App.safeReplaceCart()) return;

        App.state.cart = JSON.parse(JSON.stringify(bill.items)).map(item => ({ ...item, originalQty: item.qty }));
        App.state.activeBill = {
            id: bill.id,
            note: bill.note,
            timestamp: bill.timestamp,
            deliveryTime: bill.deliveryTime || null,
            deliveryDetails: bill.deliveryDetails || null
        };

        App.closeModals();
        App.renderCart();
        App.renderView('pos');
        if (window.innerWidth <= 1024) App.toggleMobileCart(true);
    },

    openSplitTableBillModal: (tableId) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const items = bill.items || [];
        if (items.length === 0) {
            App.alert('ยังไม่มีรายการอาหาร/เครื่องดื่มในโต๊ะนี้');
            return;
        }

        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('table-detail-modal');
        if (!overlay || !modal) return;

        const splitQty = items.map(() => 0);
        const tableTitle = bill.note || table.name;
        const fullTotal = items.reduce((sum, it) => sum + App.calcItemTotal(it), 0);

        const renderSplitUi = () => {
            const splitTotal = items.reduce((sum, it, i) => sum + ((Number(it.price) || 0) * splitQty[i]), 0);
            const remainTotal = Math.max(0, fullTotal - splitTotal);
            const splitPieces = splitQty.reduce((s, q) => s + q, 0);

            modal.innerHTML = `
                <div class="table-pad-header">
                    <div style="min-width:0; flex:1;">
                        <div style="font-size:12px; font-weight:700; color:#7c3aed;">✂️ แยกจ่ายตามสั่ง</div>
                        <div style="font-size:18px; font-weight:900; color:#0f172a; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${Utils.escapeHTML(tableTitle)}</div>
                    </div>
                    <button type="button" class="icon-btn" id="split-back-btn" title="กลับหน้าโต๊ะ" style="background:#fff; border:1px solid #d4c5a9; border-radius:50%; width:36px; height:36px;">
                        <span class="material-symbols-rounded">arrow_back</span>
                    </button>
                </div>

                <div class="table-pad-body">
                    <div class="tally-sheet-hint" style="background:#f5f3ff; color:#5b21b6;">
                        เลือกรายการและจำนวนที่ลูกค้าคนนี้จะจ่ายแยก (ส่วนที่เหลือจะยังอยู่บนโต๊ะ)
                    </div>

                    <div class="handwritten-sheet" style="padding:6px;">
                        ${items.map((item, idx) => {
                            const maxQ = Number(item.qty) || 0;
                            const selQ = splitQty[idx];
                            const unitLabel = item.unitLabel || item.unit || 'ชิ้น';
                            const subAmt = (Number(item.price) || 0) * selQ;
                            return `
                                <div class="split-item-row ${selQ > 0 ? 'selected' : ''}">
                                    <div style="flex:1; min-width:0;">
                                        <div style="font-size:14.5px; font-weight:800; color:#0f172a;">${Utils.escapeHTML(item.name)}</div>
                                        <div style="font-size:12px; color:#64748b;">
                                            มี ${maxQ} ${Utils.escapeHTML(unitLabel)} • @${Utils.formatCurrency(item.price)}
                                            ${selQ > 0 ? ` • <strong style="color:#7c3aed;">จ่าย ${Utils.formatCurrency(subAmt)}</strong>` : ''}
                                        </div>
                                    </div>
                                    <div class="split-stepper">
                                        <button type="button" class="split-btn minus" data-split-dec="${idx}" ${selQ <= 0 ? 'disabled' : ''}>−</button>
                                        <span class="split-val">${selQ}</span>
                                        <button type="button" class="split-btn plus" data-split-inc="${idx}" ${selQ >= maxQ ? 'disabled' : ''}>+</button>
                                        <button type="button" class="split-btn all" data-split-all="${idx}">${selQ === maxQ ? 'ล้าง' : 'หมด'}</button>
                                    </div>
                                </div>
                            `;
                        }).join('')}
                    </div>

                    <div class="split-summary-box">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                            <span style="font-size:13px; font-weight:700; color:#5b21b6;">ยอดแยกจ่ายรอบนี้ (${splitPieces} ชิ้น)</span>
                            <span style="font-size:26px; font-weight:900; color:#6d28d9;">${Utils.formatCurrency(splitTotal)}</span>
                        </div>
                        <div style="display:flex; justify-content:space-between; align-items:center; font-size:12.5px; color:#64748b; border-top:1px dashed #ddd6fe; padding-top:5px;">
                            <span>ยอดคงเหลือบนโต๊ะนี้</span>
                            <strong>${Utils.formatCurrency(remainTotal)}</strong>
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px; margin-bottom:8px;">
                        <button type="button" class="primary-btn" id="split-new-bill-btn" ${splitPieces <= 0 ? 'disabled' : ''} style="background:${splitPieces > 0 ? '#7c3aed' : '#94a3b8'}; padding:11px 8px; font-size:14px; font-weight:900; display:flex; align-items:center; justify-content:center; gap:5px;">
                            <span class="material-symbols-rounded" style="font-size:19px;">content_copy</span>
                            ทำเป็นบิลแยก
                        </button>
                        <button type="button" class="primary-btn" id="split-pay-btn" ${splitPieces <= 0 ? 'disabled' : ''} style="background:${splitPieces > 0 ? '#16a34a' : '#94a3b8'}; padding:11px 8px; font-size:14px; font-weight:900; display:flex; align-items:center; justify-content:center; gap:5px;">
                            <span class="material-symbols-rounded" style="font-size:19px;">payments</span>
                            รับเงินแยก (${Utils.formatCurrency(splitTotal)})
                        </button>
                    </div>
                    <button type="button" class="secondary-btn" id="split-cancel-btn" style="width:100%; padding:10px;">ยกเลิก / กลับหน้าโต๊ะ</button>
                </div>
            `;

            modal.querySelector('#split-back-btn')?.addEventListener('click', () => App.showTableDetailsModal(table, bill));
            modal.querySelector('#split-cancel-btn')?.addEventListener('click', () => App.showTableDetailsModal(table, bill));

            modal.querySelectorAll('[data-split-dec]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const i = Number(btn.getAttribute('data-split-dec'));
                    if (splitQty[i] > 0) { splitQty[i]--; renderSplitUi(); }
                });
            });
            modal.querySelectorAll('[data-split-inc]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const i = Number(btn.getAttribute('data-split-inc'));
                    const maxQ = Number(items[i].qty) || 0;
                    if (splitQty[i] < maxQ) { splitQty[i]++; renderSplitUi(); }
                });
            });
            modal.querySelectorAll('[data-split-all]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const i = Number(btn.getAttribute('data-split-all'));
                    const maxQ = Number(items[i].qty) || 0;
                    splitQty[i] = splitQty[i] === maxQ ? 0 : maxQ;
                    renderSplitUi();
                });
            });
            modal.querySelector('#split-new-bill-btn')?.addEventListener('click', () => {
                App.createSeparateBillFromSplit(table.id, splitQty);
            });
            modal.querySelector('#split-pay-btn')?.addEventListener('click', () => {
                App.confirmSplitTablePayment(table.id, splitQty);
            });
        };

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
        renderSplitUi();
    },

    createSeparateBillFromSplit: async (tableId, splitQtyList) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const items = bill.items || [];

        const selectedItems = [];
        const now = Date.now();
        items.forEach((item, idx) => {
            const payQ = Math.min(Number(item.qty) || 0, Math.max(0, Number(splitQtyList[idx]) || 0));
            if (payQ > 0) {
                const cloned = JSON.parse(JSON.stringify(item));
                cloned.qty = payQ;
                cloned.additions = [{ qty: payQ, at: now, unit: cloned.unitLabel || cloned.unit || '', deleted: false, deletedAt: null }];
                selectedItems.push(cloned);
            }
        });
        if (selectedItems.length === 0) return;

        const defaultName = `${bill.note || table.name} (แยก)`;
        const newNote = await App.prompt('ตั้งชื่อบิลแยก / ชื่อลูกค้า:', defaultName);
        if (newNote === null) return;
        const finalNote = String(newNote).trim() || defaultName;

        // Save undo & deduct from original table
        App._pushTableUndo(table.id, bill, `แยกบิลไป ${finalNote}`);
        for (let i = items.length - 1; i >= 0; i--) {
            const payQ = Math.min(Number(items[i].qty) || 0, Math.max(0, Number(splitQtyList[i]) || 0));
            if (payQ <= 0) continue;
            const item = items[i];
            App.normalizeTableItemAdditions(item, bill.timestamp);
            let diff = payQ;
            for (let k = item.additions.length - 1; k >= 0 && diff > 0; k--) {
                const entry = item.additions[k];
                if (entry.deleted) continue;
                const eq = Number(entry.qty) || 0;
                if (eq <= diff) {
                    entry.deleted = true;
                    entry.deletedAt = now;
                    diff -= eq;
                } else {
                    entry.qty = eq - diff;
                    diff = 0;
                }
            }
            item.qty = item.additions.filter(e => !e.deleted).reduce((s, e) => s + (Number(e.qty) || 0), 0);
            if (item.qty <= 0) items.splice(i, 1);
        }
        App._saveTableBillSession(table.id, bill);

        // Put separated items into an empty table (or create a new table automatically)
        const tables = DB.getTables();
        const parked = DB.getParkedCarts();
        let targetTable = tables.find(t => !t.billId || !parked.some(b => b.id === t.billId));
        if (!targetTable) {
            const nextId = tables.reduce((m, t) => Math.max(m, Number(t.id) || 0), 0) + 1;
            targetTable = { id: nextId, name: `โต๊ะ ${nextId}`, billId: null };
            tables.push(targetTable);
        }

        const newBillId = DB.generateBillId();
        targetTable.billId = newBillId;
        DB.saveTables(tables);
        DB.parkCart(selectedItems, finalNote, now, newBillId, null, null, {
            tableId: targetTable.id,
            tableName: targetTable.name
        });

        if (App.state.currentView === 'tables') {
            App.renderTablesView(App.elements.viewContainer);
        }
        App.updateParkedBadge();

        const newSession = App._ensureTableBillSession(targetTable.id);
        if (newSession) {
            App.showTableDetailsModal(newSession.table, newSession.bill);
        }
    },

    confirmSplitTablePayment: async (tableId, splitQtyList) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { table, bill } = session;
        const items = bill.items || [];

        const selectedItems = [];
        let allSelected = true;

        items.forEach((item, idx) => {
            const payQ = Math.min(Number(item.qty) || 0, Math.max(0, Number(splitQtyList[idx]) || 0));
            if (payQ < (Number(item.qty) || 0)) allSelected = false;
            if (payQ > 0) {
                selectedItems.push({
                    ...JSON.parse(JSON.stringify(item)),
                    qty: payQ,
                    originalQty: payQ
                });
            }
        });

        if (selectedItems.length === 0) return;

        // If user selected every item on the table, run normal full table checkout
        if (allSelected) {
            await App.checkoutTableDirectly(tableId);
            return;
        }

        if (!await App.safeReplaceCart()) return;

        // Save undo snapshot & deduct paid items from table bill while keeping table open
        App._pushTableUndo(table.id, bill, 'แยกจ่ายตามสั่ง');
        const now = Date.now();
        for (let i = items.length - 1; i >= 0; i--) {
            const payQ = Math.min(Number(items[i].qty) || 0, Math.max(0, Number(splitQtyList[i]) || 0));
            if (payQ <= 0) continue;
            const item = items[i];
            App.normalizeTableItemAdditions(item, bill.timestamp);
            let diff = payQ;
            for (let k = item.additions.length - 1; k >= 0 && diff > 0; k--) {
                const entry = item.additions[k];
                if (entry.deleted) continue;
                const eq = Number(entry.qty) || 0;
                if (eq <= diff) {
                    entry.deleted = true;
                    entry.deletedAt = now;
                    diff -= eq;
                } else {
                    entry.qty = eq - diff;
                    diff = 0;
                }
            }
            item.qty = item.additions.filter(e => !e.deleted).reduce((s, e) => s + (Number(e.qty) || 0), 0);
            if (item.qty <= 0) {
                items.splice(i, 1);
            }
        }
        App._saveTableBillSession(table.id, bill);

        // Load ONLY the split items into POS cart with table history metadata (does not close the parent table)
        App.state.cart = selectedItems;
        App.state.activeBill = {
            id: DB.generateBillId(),
            note: `${bill.note || table.name} (แยกจ่าย)`,
            timestamp: bill.timestamp || Date.now(),
            tableId: table.id,
            tableName: table.name,
            isSplitPartial: true
        };
        App.closeModals();
        App.renderCart();
        App.renderView('pos');

        const total = App.state.cart.reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        if (total > 0) {
            App.showPaymentModal();
        }
    },

    checkoutTableDirectly: async (tableId) => {
        const session = App._ensureTableBillSession(tableId);
        if (!session) return;
        const { bill } = session;

        if (!await App.safeReplaceCart()) return;

        App.state.cart = JSON.parse(JSON.stringify(bill.items)).map(item => ({ ...item, originalQty: item.qty }));
        App.state.activeBill = {
            id: bill.id,
            note: bill.note,
            timestamp: bill.timestamp,
            deliveryTime: bill.deliveryTime || null,
            deliveryDetails: bill.deliveryDetails || null
        };

        App.closeModals();
        App.renderCart();
        App.renderView('pos');

        const total = App.state.cart.reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        if (total > 0) {
            App.showPaymentModal();
        }
    },

    cancelTableBill: async (tableId) => {
        const tables = DB.getTables();
        const table = tables.find(item => String(item.id) === String(tableId) || Number(item.id) === Number(tableId));
        if (!table?.billId) return;
        const bill = DB.getParkedCarts().find(item => String(item.id) === String(table.billId));
        const total = (bill?.items || []).reduce((sum, item) => sum + App.calcItemTotal(item), 0);
        const confirmed = await App.confirm(
            `ยืนยันยกเลิกบิล ${table.name}\n${bill?.note ? `ลูกค้า: ${bill.note}\n` : ''}ยอดรวม ${Utils.formatCurrency(total)}\n\nบิลจะออกจากโต๊ะและย้ายไปถังขยะเพื่อให้กู้คืนได้`,
            'ยกเลิกบิลโต๊ะ'
        );
        if (!confirmed) return;
        App.closeBillSession(table.billId, 'cancelled');
        App.closeModals();
        App.renderView('tables');
        await App.alert(`ล้างบิล ${table.name} แล้ว`);
    },

    // --- Past Days History for Tables & Delivery Orders ---
    _collectTableAndDeliveryHistory: () => {
        const orders = DB.getOrders ? DB.getOrders() : [];
        const sales = DB.getSales ? DB.getSales() : [];
        const parked = DB.getParkedCarts ? DB.getParkedCarts() : [];
        const tables = DB.getTables ? DB.getTables() : [];

        const mapById = new Map();

        const normalizeRecord = (raw, source) => {
            const id = String(raw.billId || raw.id || '');
            if (!id) return;
            const isDelivery = Boolean(raw.deliveryTime || raw.scheduledAt || raw.orderType === 'delivery' || (raw.deliveryDetails && (raw.deliveryDetails.address || raw.deliveryDetails.map)));
            const isTable = !isDelivery && Boolean(raw.tableId || raw.tableName || raw.orderType === 'table' || raw.note);
            if (!isDelivery && !isTable) return;

            const openedAt = Number(raw.openedAt || raw.createdAt || raw.timestamp || (raw.date ? new Date(raw.date).getTime() : 0)) || Date.now();
            const closedAt = Number(raw.closedAt || (raw.status === 'paid' && raw.updatedAt ? raw.updatedAt : (source === 'sale' && raw.date ? new Date(raw.date).getTime() : 0))) || null;
            const dispatchedAt = Number(raw.dispatchedAt) || null;
            const scheduledAt = raw.scheduledAt || raw.deliveryTime || null;
            const items = Array.isArray(raw.items) ? raw.items : [];
            const total = Number(raw.total) || items.reduce((s, i) => s + App.calcItemTotal(i), 0);

            const prev = mapById.get(id) || {};
            mapById.set(id, {
                id,
                orderType: isDelivery ? 'delivery' : 'table',
                title: raw.note || raw.tableName || prev.title || (isDelivery ? 'ออเดอร์ส่ง' : 'บิลโต๊ะ'),
                tableName: raw.tableName || prev.tableName || null,
                tableId: raw.tableId || prev.tableId || null,
                status: source === 'parked' ? 'open' : (raw.status || (source === 'sale' ? 'paid' : prev.status || 'paid')),
                openedAt: prev.openedAt ? Math.min(prev.openedAt, openedAt) : openedAt,
                closedAt: closedAt || prev.closedAt || null,
                dispatchedAt: dispatchedAt || prev.dispatchedAt || null,
                scheduledAt: scheduledAt || prev.scheduledAt || null,
                deliveryDetails: raw.deliveryDetails || prev.deliveryDetails || null,
                deletionLog: (Array.isArray(raw.deletionLog) && raw.deletionLog.length > 0) ? raw.deletionLog : (prev.deletionLog || []),
                items: items.length > 0 ? items : (prev.items || []),
                total: total || prev.total || 0,
                paymentMethod: raw.paymentMethod || prev.paymentMethod || null
            });
        };

        orders.forEach(o => normalizeRecord(o, 'order'));
        sales.forEach(s => normalizeRecord(s, 'sale'));
        parked.forEach(p => {
            const linkedTable = tables.find(t => String(t.billId) === String(p.id));
            normalizeRecord({ ...p, tableId: linkedTable?.id || p.tableId, tableName: linkedTable?.name || p.tableName }, 'parked');
        });

        return Array.from(mapById.values()).sort((a, b) => (b.closedAt || b.openedAt) - (a.closedAt || a.openedAt));
    },

    printHistoryTableBill: (recordId) => {
        const all = App._collectTableAndDeliveryHistory();
        const rec = all.find(r => String(r.id) === String(recordId));
        if (!rec) return;
        const saleObj = {
            id: rec.id,
            billId: rec.id,
            date: new Date(rec.closedAt || rec.openedAt || Date.now()).toISOString(),
            items: (rec.items || []).map(it => ({ ...it, finalLineTotal: App.calcItemTotal(it) })),
            total: Number(rec.total) || (rec.items || []).reduce((s, i) => s + App.calcItemTotal(i), 0),
            received: Number(rec.total) || 0,
            change: 0,
            paymentMethod: rec.paymentMethod || 'cash',
            note: rec.title || rec.tableName || ''
        };
        if (typeof App.printReceipt === 'function') {
            App.printReceipt(saleObj);
        } else {
            App.viewHistoryBillDetail(recordId);
            setTimeout(() => window.print(), 250);
        }
    },

    editHistoryTableBill: async (recordId) => {
        const all = App._collectTableAndDeliveryHistory();
        const rec = all.find(r => String(r.id) === String(recordId));
        if (!rec) return;

        // If still open on a table, open that table's pad directly
        if (rec.status === 'open') {
            const tables = DB.getTables();
            const activeTable = tables.find(t => String(t.billId) === String(rec.id));
            if (activeTable) {
                const session = App._ensureTableBillSession(activeTable.id);
                if (session) {
                    App.showTableDetailsModal(session.table, session.bill);
                    return;
                }
            }
        }

        // Otherwise open in-place Table History Bill Editor (stays on table UI, no jump to POS)
        App.openEditClosedTableBillModal(rec.id);
    },

    openEditClosedTableBillModal: (recordId) => {
        const sales = DB.getSales ? DB.getSales() : [];
        const saleIdx = sales.findIndex(s => String(s.billId || s.id) === String(recordId));
        if (saleIdx < 0) {
            App.viewHistoryBillDetail(recordId);
            return;
        }
        const sale = sales[saleIdx];
        const workingItems = JSON.parse(JSON.stringify(sale.items || []));
        let workingNote = sale.note || sale.customerSnapshot?.name || sale.tableName || 'บิลโต๊ะ';

        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('table-detail-modal');
        if (!overlay || !modal) return;

        const renderEditor = () => {
            const newTotal = workingItems.reduce((sum, it) => sum + ((Number(it.price) || 0) * (Number(it.qty) || 0)), 0);
            modal.innerHTML = `
                <div class="table-pad-header">
                    <div style="flex:1; min-width:0;">
                        <div style="font-size:11.5px; font-weight:800; color:#1d4ed8;">✏️ แก้ไขบิลย้อนหลัง #${Utils.escapeHTML(recordId)}</div>
                        <input type="text" id="hist-edit-note" value="${Utils.escapeHTML(workingNote)}" class="table-pad-name-input" style="font-size:16px; margin-top:2px;">
                    </div>
                    <button type="button" class="icon-btn" id="hist-edit-back" style="background:#fff; border:1px solid #cbd5e1; border-radius:50%; width:36px; height:36px;">
                        <span class="material-symbols-rounded">arrow_back</span>
                    </button>
                </div>
                <div class="table-pad-body">
                    <div class="handwritten-sheet" style="padding:6px;">
                        ${workingItems.length > 0 ? workingItems.map((it, idx) => `
                            <div class="split-item-row">
                                <div style="flex:1; min-width:0;">
                                    <div style="font-size:14.5px; font-weight:800; color:#0f172a;">${Utils.escapeHTML(App.getTableDisplayName(it))}</div>
                                    <div style="display:flex; align-items:center; gap:6px; margin-top:3px;">
                                        <span style="font-size:12px; color:#64748b;">ราคา:</span>
                                        <input type="number" data-hprice="${idx}" value="${Number(it.price) || 0}" min="0" style="width:72px; padding:3px 6px; font-size:13px; font-weight:800; border:1px solid #cbd5e1; border-radius:6px; text-align:right;">
                                    </div>
                                </div>
                                <div class="split-stepper">
                                    <button type="button" class="split-btn minus" data-hdec="${idx}">−</button>
                                    <span class="split-val">${it.qty}</span>
                                    <button type="button" class="split-btn plus" data-hinc="${idx}">+</button>
                                </div>
                            </div>
                        `).join('') : '<div style="text-align:center; padding:18px; color:#94a3b8;">ไม่มีรายการในบิลนี้</div>'}
                    </div>

                    <div style="background:#eff6ff; border:2px solid #3b82f6; border-radius:12px; padding:10px 14px; display:flex; justify-content:space-between; align-items:center; margin-bottom:12px;">
                        <span style="font-size:15px; font-weight:800; color:#1e40af;">ยอดรวมใหม่</span>
                        <span style="font-size:26px; font-weight:900; color:#1d4ed8;">${Utils.formatCurrency(newTotal)}</span>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr 2fr; gap:8px;">
                        <button type="button" class="secondary-btn" id="hist-edit-cancel" style="padding:11px;">ยกเลิก</button>
                        <button type="button" class="primary-btn" id="hist-edit-save" style="background:#15803d; padding:11px; font-size:15px; font-weight:900; display:flex; align-items:center; justify-content:center; gap:5px;">
                            <span class="material-symbols-rounded">save</span> บันทึกการแก้ไขบิล
                        </button>
                    </div>
                </div>
            `;

            const goBack = () => {
                const st = App._historyModalState || { filterType: 'table', dateFilter: 'all', customDate: '', searchQuery: '' };
                App.openTableDeliveryHistoryModal(st.filterType, st.dateFilter, st.customDate, st.searchQuery);
            };
            modal.querySelector('#hist-edit-back')?.addEventListener('click', goBack);
            modal.querySelector('#hist-edit-cancel')?.addEventListener('click', goBack);
            modal.querySelector('#hist-edit-note')?.addEventListener('input', (e) => { workingNote = e.target.value; });
            modal.querySelectorAll('[data-hprice]').forEach(inp => {
                inp.addEventListener('change', (e) => {
                    const i = Number(inp.getAttribute('data-hprice'));
                    workingItems[i].price = Math.max(0, Number(e.target.value) || 0);
                    renderEditor();
                });
            });
            modal.querySelectorAll('[data-hdec]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const i = Number(btn.getAttribute('data-hdec'));
                    if (workingItems[i].qty > 1) workingItems[i].qty--;
                    else workingItems.splice(i, 1);
                    renderEditor();
                });
            });
            modal.querySelectorAll('[data-hinc]').forEach(btn => {
                btn.addEventListener('click', () => {
                    const i = Number(btn.getAttribute('data-hinc'));
                    workingItems[i].qty = (Number(workingItems[i].qty) || 0) + 1;
                    renderEditor();
                });
            });
            modal.querySelector('#hist-edit-save')?.addEventListener('click', async () => {
                const updatedTotal = workingItems.reduce((sum, it) => sum + ((Number(it.price) || 0) * (Number(it.qty) || 0)), 0);
                sale.items = workingItems.map(it => ({ ...it, finalLineTotal: (Number(it.price) || 0) * (Number(it.qty) || 0) }));
                sale.total = updatedTotal;
                sale.note = workingNote;
                if (sale.customerSnapshot) sale.customerSnapshot.name = workingNote;
                if (typeof DB.saveSales === 'function') await DB.saveSales(sales);
                else localStorage.setItem('pos_sales', JSON.stringify(sales));
                App.playScanFeedback(true);
                goBack();
            });
        };

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
        renderEditor();
    },

    openTableDeliveryHistoryModal: (filterType = 'all', dateFilter = 'all', customDate = '', searchQuery = '') => {
        App._historyModalState = { filterType, dateFilter, customDate, searchQuery };
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('table-detail-modal');
        if (!overlay || !modal) return;

        modal.classList.add('table-pad-modal');
        modal.style.maxWidth = '720px';

        const allRecords = App._collectTableAndDeliveryHistory();
        const now = new Date();
        const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
        const startOfYesterday = startOfToday - 86400000;
        const startOf7Days = startOfToday - 7 * 86400000;

        const filtered = allRecords.filter(rec => {
            if (filterType !== 'all' && rec.orderType !== filterType) return false;
            const refTime = rec.openedAt || rec.closedAt || 0;
            if (dateFilter === 'today' && refTime < startOfToday) return false;
            if (dateFilter === 'yesterday' && (refTime < startOfYesterday || refTime >= startOfToday)) return false;
            if (dateFilter === '7days' && refTime < startOf7Days) return false;
            if (dateFilter === 'custom' && customDate) {
                const d = new Date(refTime);
                const pad = n => String(n).padStart(2, '0');
                const ymd = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
                if (ymd !== customDate) return false;
            }
            if (searchQuery) {
                const q = searchQuery.toLowerCase();
                const inTitle = (rec.title || '').toLowerCase().includes(q) || (rec.tableName || '').toLowerCase().includes(q);
                const inAddr = (rec.deliveryDetails?.address || '').toLowerCase().includes(q);
                const inItems = (rec.items || []).some(it => (it.name || '').toLowerCase().includes(q));
                if (!inTitle && !inAddr && !inItems) return false;
            }
            return true;
        });

        const fmtTime = (ms) => {
            if (!ms) return '-';
            return new Date(ms).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' }) + ' น.';
        };
        const fmtDateShort = (ms) => {
            if (!ms) return '';
            return new Date(ms).toLocaleDateString('th-TH', { day: '2-digit', month: 'short', year: '2-digit' });
        };

        const cardsHtml = filtered.length > 0 ? filtered.map(rec => {
            const isDelivery = rec.orderType === 'delivery';
            const dateBadge = fmtDateShort(rec.openedAt);
            const openTimeStr = fmtTime(rec.openedAt);
            const closeTimeStr = rec.closedAt ? fmtTime(rec.closedAt) : (rec.status === 'open' ? 'กำลังเปิดอยู่' : '-');
            const durationStr = rec.closedAt ? App.formatDurationText(rec.openedAt, rec.closedAt) : App.formatDurationText(rec.openedAt, Date.now());
            const schedStr = rec.scheduledAt ? fmtTime(new Date(rec.scheduledAt).getTime()) : '-';
            const dispStr = rec.dispatchedAt ? fmtTime(rec.dispatchedAt) : 'ไม่ได้กดออกส่ง';

            const statusColor = rec.status === 'open' ? '#f59e0b' : (rec.status === 'cancelled' ? '#ef4444' : '#16a34a');
            const statusBadge = rec.status === 'open'
                ? '<span style="background:#fef3c7; color:#b45309; padding:1px 7px; border-radius:99px; font-size:11px; font-weight:800;">กำลังเปิด</span>'
                : (rec.status === 'cancelled'
                    ? '<span style="background:#fee2e2; color:#b91c1c; padding:1px 7px; border-radius:99px; font-size:11px; font-weight:800;">ยกเลิก</span>'
                    : '<span style="background:#dcfce7; color:#15803d; padding:1px 7px; border-radius:99px; font-size:11px; font-weight:800;">จ่ายแล้ว</span>');

            const displayTitle = (rec.title && rec.tableName && rec.title !== rec.tableName)
                ? `${rec.tableName} • ${rec.title}`
                : (rec.title || rec.tableName || 'โต๊ะ');

            const itemsSummary = (rec.items || []).map(it => {
                const dName = App.getTableDisplayName(it);
                return `${Utils.escapeHTML(dName)} <strong>×${it.qty || 1}</strong>`;
            }).join(' • ');

            const timeLine = isDelivery
                ? `${dateBadge} • สั่ง ${openTimeStr} • นัด ${schedStr}${rec.dispatchedAt ? ` • ส่ง ${dispStr}` : ''}`
                : `${dateBadge} • ${openTimeStr} → ${closeTimeStr} (${durationStr})`;

            return `
                <div onclick="App.viewHistoryBillDetail('${rec.id}')" style="background:#fff; border:1px solid #e2e8f0; border-left:5px solid ${statusColor}; border-radius:12px; padding:9px 11px; box-shadow:0 2px 5px rgba(15,23,42,0.05); cursor:pointer;">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; margin-bottom:4px;">
                        <div style="display:flex; align-items:center; gap:6px; min-width:0; flex-wrap:wrap;">
                            <span style="font-size:15px; font-weight:900; color:#0f172a;">${isDelivery ? '🛵' : '🍽️'} ${Utils.escapeHTML(displayTitle)}</span>
                            ${statusBadge}
                        </div>
                        <div style="font-size:20px; font-weight:900; color:#b45309; white-space:nowrap;">${Utils.formatCurrency(rec.total)}</div>
                    </div>

                    <div style="font-size:11.5px; color:#475569; margin-bottom:5px; display:flex; justify-content:space-between; gap:6px; flex-wrap:wrap;">
                        <span>🕒 ${timeLine}</span>
                        <span style="color:#94a3b8;">${(rec.items || []).length} รายการ</span>
                    </div>

                    <div style="font-size:12px; color:#334155; background:#f8fafc; border-radius:7px; padding:5px 8px; margin-bottom:7px; line-height:1.35;">
                        ${itemsSummary || '<span style="color:#94a3b8;">ไม่มีรายการสินค้า</span>'}
                    </div>

                    <div style="display:grid; grid-template-columns: repeat(3, 1fr); gap:6px;" onclick="event.stopPropagation()">
                        <button type="button" class="secondary-btn" onclick="App.printHistoryTableBill('${rec.id}')" style="padding:5px 4px; font-size:12px; font-weight:800; display:flex; align-items:center; justify-content:center; gap:4px; color:#0f172a; border-color:#cbd5e1; min-height:34px;">
                            <span class="material-symbols-rounded" style="font-size:16px;">print</span> พิมพ์
                        </button>
                        <button type="button" class="secondary-btn" onclick="App.editHistoryTableBill('${rec.id}')" style="padding:5px 4px; font-size:12px; font-weight:800; display:flex; align-items:center; justify-content:center; gap:4px; color:#1d4ed8; border-color:#93c5fd; background:#eff6ff; min-height:34px;">
                            <span class="material-symbols-rounded" style="font-size:16px;">edit</span> แก้ไข
                        </button>
                        <button type="button" class="primary-btn" onclick="App.repeatOrderFromHistory('${rec.id}')" style="padding:5px 4px; font-size:12px; font-weight:800; background:#0f172a; display:flex; align-items:center; justify-content:center; gap:4px; min-height:34px;">
                            <span class="material-symbols-rounded" style="font-size:16px;">replay</span> สั่งซ้ำ
                        </button>
                    </div>
                </div>
            `;
        }).join('') : `
            <div style="text-align:center; padding:36px 16px; color:#64748b; background:#fff; border-radius:12px; border:1px dashed #cbd5e1;">
                <span class="material-symbols-rounded" style="font-size:44px; opacity:0.45; display:block; margin-bottom:6px;">history</span>
                ไม่พบประวัติในช่วงเวลาที่เลือก
            </div>
        `;

        modal.innerHTML = `
            <div class="table-pad-header">
                <div>
                    <div style="font-size:18px; font-weight:900; color:#0f172a; display:flex; align-items:center; gap:6px;">
                        <span class="material-symbols-rounded">history</span>
                        📜 ประวัติย้อนหลัง (โต๊ะ & ออเดอร์ส่ง)
                    </div>
                    <div style="font-size:12px; color:#64748b;">ดูเวลาเริ่มเปิดโต๊ะ • เวลาเช็คบิล • เวลาสั่งและออกส่ง พร้อมรอยจดรายครั้ง</div>
                </div>
                <button class="icon-btn" onclick="App.closeModals()" style="background:#fff; border:1px solid #cbd5e1; border-radius:50%; width:36px; height:36px;">
                    <span class="material-symbols-rounded">close</span>
                </button>
            </div>

            <div class="table-pad-body">
                <!-- Filter Controls -->
                <div style="background:#f8fafc; border:1px solid #e2e8f0; border-radius:12px; padding:10px 12px; margin-bottom:12px; display:flex; flex-direction:column; gap:8px;">
                    <div style="display:flex; gap:6px; flex-wrap:wrap; justify-content:space-between;">
                        <div style="display:flex; gap:4px; flex-wrap:wrap;">
                            ${[
                                ['all', 'ทั้งหมด'],
                                ['table', '🍽️ เฉพาะโต๊ะ'],
                                ['delivery', '🛵 เฉพาะออเดอร์ส่ง']
                            ].map(([val, label]) => `
                                <button type="button" onclick="App.openTableDeliveryHistoryModal('${val}', '${dateFilter}', '${customDate}', '${Utils.escapeHTML(searchQuery)}')"
                                    style="padding:5px 11px; font-size:12.5px; font-weight:800; border-radius:8px; border:1px solid ${filterType === val ? '#0f172a' : '#cbd5e1'}; background:${filterType === val ? '#0f172a' : '#fff'}; color:${filterType === val ? '#fff' : '#334155'}; cursor:pointer;">
                                    ${label}
                                </button>
                            `).join('')}
                        </div>
                        <div style="display:flex; gap:4px; flex-wrap:wrap;">
                            ${[
                                ['all', 'ทุกวัน'],
                                ['today', 'วันนี้'],
                                ['yesterday', 'เมื่อวาน'],
                                ['7days', '7 วันล่าสุด']
                            ].map(([val, label]) => `
                                <button type="button" onclick="App.openTableDeliveryHistoryModal('${filterType}', '${val}', '', '${Utils.escapeHTML(searchQuery)}')"
                                    style="padding:5px 10px; font-size:12px; font-weight:700; border-radius:8px; border:1px solid ${dateFilter === val ? '#0284c7' : '#cbd5e1'}; background:${dateFilter === val ? '#0284c7' : '#fff'}; color:${dateFilter === val ? '#fff' : '#334155'}; cursor:pointer;">
                                    ${label}
                                </button>
                            `).join('')}
                        </div>
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr auto; gap:8px; align-items:center;">
                        <input type="search" value="${Utils.escapeHTML(searchQuery)}" placeholder="🔍 ค้นหาชื่อโต๊ะ, ชื่อลูกค้า, ที่อยู่, หรือชื่อสินค้า..."
                            oninput="App.openTableDeliveryHistoryModal('${filterType}', '${dateFilter}', '${customDate}', this.value)"
                            style="padding:7px 10px; font-size:13px; border:1px solid #cbd5e1; border-radius:8px; width:100%; box-sizing:border-box;">
                        <input type="date" value="${customDate}"
                            onchange="App.openTableDeliveryHistoryModal('${filterType}', 'custom', this.value, '${Utils.escapeHTML(searchQuery)}')"
                            style="padding:6px 9px; font-size:12.5px; border:1px solid #cbd5e1; border-radius:8px;">
                    </div>
                </div>

                <div style="display:flex; flex-direction:column; gap:10px; max-height:62vh; overflow-y:auto; padding-right:2px;">
                    ${cardsHtml}
                </div>
            </div>
        `;

        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
    },

    viewHistoryBillDetail: (billId) => {
        const allRecords = App._collectTableAndDeliveryHistory();
        const rec = allRecords.find(r => String(r.id) === String(billId));
        if (!rec) return;

        // If this bill is still open in parkedCarts, open the live pad
        const activeParked = DB.getParkedCarts().find(b => String(b.id) === String(billId));
        if (activeParked) {
            if (activeParked.deliveryTime) {
                App.openDeliveryBillPad(billId);
            } else {
                const tbl = DB.getTables().find(t => String(t.billId) === String(billId));
                if (tbl) App.handleTableClick(tbl.id);
            }
            return;
        }

        const modal = document.getElementById('table-detail-modal');
        if (!modal) return;
        const isDelivery = rec.orderType === 'delivery';
        const openStr = new Date(rec.openedAt).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' });
        const closeStr = rec.closedAt ? new Date(rec.closedAt).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : '-';
        const dispStr = rec.dispatchedAt ? new Date(rec.dispatchedAt).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'short' }) : '-';
        const prevState = App._historyModalState || { filterType: 'all', dateFilter: 'all', customDate: '', searchQuery: '' };

        modal.innerHTML = `
            <div class="table-pad-header">
                <div>
                    <div style="font-size:17px; font-weight:900; color:#0f172a;">
                        ${isDelivery ? '🛵 รายละเอียดประวัติออเดอร์ส่ง' : '🍽️ รายละเอียดประวัติบิลโต๊ะ'} — ${Utils.escapeHTML(rec.title)}
                    </div>
                    <div style="font-size:12px; color:#64748b;">เลขบิล #${Utils.escapeHTML(rec.id)}</div>
                </div>
                <button class="icon-btn" onclick="App.openTableDeliveryHistoryModal('${prevState.filterType}', '${prevState.dateFilter}', '${prevState.customDate}', '${Utils.escapeHTML(prevState.searchQuery)}')" title="กลับหน้าประวัติ">
                    <span class="material-symbols-rounded">arrow_back</span>
                </button>
            </div>
            <div class="table-pad-body">
                <div style="background:#f8fafc; border:1px solid #cbd5e1; border-radius:12px; padding:12px; margin-bottom:12px; font-size:13px; line-height:1.6;">
                    ${isDelivery ? `
                        <div>📝 <strong>เวลาสั่ง:</strong> ${openStr} น.</div>
                        <div>🛵 <strong>เวลาออกส่ง:</strong> ${dispStr} ${rec.dispatchedAt ? 'น.' : ''}</div>
                        <div>🏁 <strong>เวลาเช็คบิล/รับเงิน:</strong> ${closeStr} ${rec.closedAt ? 'น.' : ''}</div>
                        ${rec.deliveryDetails?.address ? `<div>📍 <strong>ที่อยู่จัดส่ง:</strong> ${Utils.escapeHTML(rec.deliveryDetails.address)}</div>` : ''}
                    ` : `
                        <div>🟢 <strong>เวลาเริ่มเปิดโต๊ะ:</strong> ${openStr} น.</div>
                        <div>🏁 <strong>เวลาเช็คบิล:</strong> ${closeStr} ${rec.closedAt ? 'น.' : ''}</div>
                        <div>⏱️ <strong>ระยะเวลานั่งรวม:</strong> ${App.formatDurationText(rec.openedAt, rec.closedAt || Date.now())}</div>
                    `}
                </div>

                <div class="handwritten-sheet" style="margin-bottom:14px;">
                    ${(rec.items || []).map((item, idx) => {
                        App.normalizeTableItemAdditions(item, rec.openedAt);
                        const expr = App.formatTableTallyExpression(item);
                        const lineTotal = App.calcItemTotal(item);
                        const unitLabel = item.unitLabel || item.unit || 'ชิ้น';
                        return `
                            <div class="tally-row">
                                <div class="tally-main-line">
                                    <div class="tally-item-title">${idx + 1}. ${Utils.escapeHTML(item.name)} (@${Utils.formatCurrency(item.price)})</div>
                                    <div class="tally-expr-btn" style="cursor:default;">${Utils.escapeHTML(expr)} = ${item.qty} ${Utils.escapeHTML(unitLabel)} (${Utils.formatCurrency(lineTotal)})</div>
                                </div>
                                <div style="margin-top:6px; font-size:12px; color:#475569; display:flex; flex-wrap:wrap; gap:6px;">
                                    ${item.additions.map((a, aIdx) => {
                                        const t = new Date(a.at || rec.openedAt).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });
                                        if (a.deleted) {
                                            return `<span style="background:#fee2e2; color:#991b1b; padding:2px 6px; border-radius:6px;"><s>ครั้งที่ ${aIdx + 1}: +${a.qty} (${t} น.)</s> ลบแล้ว</span>`;
                                        }
                                        return `<span style="background:#f1f5f9; color:#0f172a; padding:2px 7px; border-radius:6px;">ครั้งที่ ${aIdx + 1}: <strong>+${a.qty}</strong> เมื่อ ${t} น.</span>`;
                                    }).join('')}
                                </div>
                            </div>
                        `;
                    }).join('')}
                </div>

                <div style="background:#fef3c7; border:2px solid #f59e0b; border-radius:12px; padding:12px 16px; display:flex; justify-content:space-between; align-items:center; margin-bottom:14px;">
                    <strong style="font-size:18px; color:#78350f;">ยอดรวมสุทธิ</strong>
                    <strong style="font-size:26px; color:#b45309;">${Utils.formatCurrency(rec.total)}</strong>
                </div>

                <div style="display:flex; gap:10px;">
                    <button type="button" class="secondary-btn" style="flex:1;" onclick="App.openTableDeliveryHistoryModal('${prevState.filterType}', '${prevState.dateFilter}', '${prevState.customDate}', '${Utils.escapeHTML(prevState.searchQuery)}')">
                        กลับหน้าประวัติ
                    </button>
                    <button type="button" class="primary-btn" style="flex:2; background:#0f172a;" onclick="App.repeatOrderFromHistory('${rec.id}')">
                        🔁 สั่งซ้ำ / เปิดบิลใหม่จากประวัตินี้
                    </button>
                </div>
            </div>
        `;
    },

    repeatOrderFromHistory: async (billId) => {
        const allRecords = App._collectTableAndDeliveryHistory();
        const rec = allRecords.find(r => String(r.id) === String(billId));
        if (!rec) return;

        const now = Date.now();
        const freshItems = (rec.items || []).map(it => {
            const qty = Math.max(1, Number(it.qty) || 1);
            const unit = it.unitLabel || it.unit || '';
            return {
                ...it,
                qty,
                additions: [{ qty, at: now, unit, deleted: false, deletedAt: null }]
            };
        });

        if (rec.orderType === 'delivery') {
            const newBillId = DB.generateBillId();
            const targetDate = new Date(now + 30 * 60000);
            const deliveryDetails = rec.deliveryDetails ? JSON.parse(JSON.stringify(rec.deliveryDetails)) : { address: '', map: '', image: null };
            DB.parkCart(freshItems, rec.title || 'ลูกค้าสั่งส่ง', now, newBillId, targetDate.toISOString(), deliveryDetails, {
                deletionLog: [],
                dispatchedAt: null
            });
            const session = App._ensureTableBillSession(newBillId);
            if (session) {
                App._tablePadState = { tableId: session.table.id, expandedTimeRows: {}, calculatedRows: {}, allCalculated: false, quickSearch: '' };
                App.showTableDetailsModal(session.table, session.bill);
            }
            return;
        }

        // For Table history: let user choose an available table or open a new delivery order
        const tables = DB.getTables();
        const emptyTable = tables.find(t => !t.billId && t.name === rec.tableName) || tables.find(t => !t.billId);
        if (!emptyTable) {
            await App.alert('ขณะนี้ไม่มีโต๊ะว่าง กรุณาเคลียร์โต๊ะก่อนสั่งซ้ำลงโต๊ะ');
            return;
        }
        const newBillId = DB.generateBillId();
        emptyTable.billId = newBillId;
        DB.saveTables(tables);
        DB.parkCart(freshItems, rec.title || emptyTable.name, now, newBillId, null, null, {
            deletionLog: [],
            tableId: emptyTable.id,
            tableName: emptyTable.name
        });
        const session = App._ensureTableBillSession(emptyTable.id);
        if (session) {
            App._tablePadState = { tableId: session.table.id, expandedTimeRows: {}, calculatedRows: {}, allCalculated: false, quickSearch: '' };
            App.showTableDetailsModal(session.table, session.bill);
        }
    },

    // --- Price Check ---
    addPriceCheckItem: (product, isPack = false) => {
        const qty = isPack ? (Number(product.wholesaleQty || product.unitsPerBox) || 1) : 1;
        const existing = App.state.priceCheckCart.find(item => item.id === product.id);
        if (existing) existing.qty += qty;
        else App.state.priceCheckCart.push({ ...product, qty });
    },

    updatePriceCheckItem: (productId, change) => {
        const item = App.state.priceCheckCart.find(entry => entry.id === productId);
        if (!item) return;
        item.qty += change;
        if (item.qty <= 0) App.state.priceCheckCart = App.state.priceCheckCart.filter(entry => entry.id !== productId);
        const product = App.state.products.find(entry => entry.id === productId) || item;
        App.showScannerPriceResult(product, product.barcode || 'รายการด่วน', { skipSpeech: true });
    },

    clearPriceCheckCart: () => {
        App.state.priceCheckCart = [];
        App.closeModals();
    },

    startPriceCheckCheckout: async () => {
        if (!App.state.priceCheckCart.length) return;
        App.state.cart = App.state.priceCheckCart.map(item => ({ ...item }));
        App.state.priceCheckCart = [];
        await DB.saveSettings({ scannerPriceCheckMode: false });
        App.updateScannerPriceCheckButton();
        await App.releasePriceCheckWakeLock();
        App.renderCart();
        App.showPaymentModal();
    },

    startPriceCheckCountdown: (seconds = 3) => {
        if (App._priceCheckTimer) {
            clearInterval(App._priceCheckTimer);
            App._priceCheckTimer = null;
        }
        let remaining = seconds;
        const updateText = () => {
            const countEl = document.getElementById('price-check-countdown');
            if (countEl) countEl.textContent = remaining;
        };
        updateText();
        App._priceCheckTimer = setInterval(() => {
            remaining--;
            updateText();
            if (remaining <= 0) {
                if (App._priceCheckTimer) {
                    clearInterval(App._priceCheckTimer);
                    App._priceCheckTimer = null;
                }
                App.closeModals({ autoClosed: true });
            }
        }, 1000);
    },

    showScannerPriceResult: (product, barcode, options = {}) => {
        App.closeModals({ preserveScannerCooldown: true });
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('price-check-modal');
        const unitLabel = product.unitLabel || 'ชิ้น';
        const stock = Number(product.stock) || 0;
        const packQty = Number(product.wholesaleQty || product.unitsPerBox) || 1;
        const isPack = options.isPack === true;
        const price = isPack
            ? (Number(product.wholesalePrice) > 0 ? Number(product.wholesalePrice) : Number(product.price || 0) * packQty)
            : Number(product.price) || 0;
        const priceLabel = isPack ? `ราคาลัง/แพ็ก (${packQty} ${unitLabel})` : `ราคาต่อ ${unitLabel}`;
        const imageHtml = product.image
            ? `<img src="${product.image}" alt="รูป ${Utils.escapeHTML(product.name)}">`
            : '<span class="material-symbols-rounded">inventory_2</span>';
        const quickItem = App.state.priceCheckCart.find(item => item.id === product.id);
        const quickQty = quickItem?.qty || 0;
        const quickCount = App.state.priceCheckCart.reduce((sum, item) => sum + item.qty, 0);
        const quickTotal = App.state.priceCheckCart.reduce((sum, item) => sum + App.calcItemTotal(item), 0);

        modal.className = 'modal scanner-price-result';
        modal.innerHTML = `
            <div class="scanner-price-mode-badge">
                <span class="material-symbols-rounded">price_check</span>
                โหมดเช็กราคา · ไม่เข้าบิล
            </div>
            <button class="scanner-price-close" type="button" onclick="App.closeModals()" aria-label="ปิด">
                <span class="material-symbols-rounded">close</span>
            </button>
            <div class="scanner-price-image">${imageHtml}</div>
            <div class="scanner-price-body">
                <div class="scanner-price-name">${Utils.escapeHTML(product.name)}</div>
                <div class="scanner-price-code">อ่านได้: ${Utils.escapeHTML(barcode)}</div>
                <div class="scanner-price-label">${priceLabel}</div>
                <div class="scanner-price-value">${Utils.formatCurrency(price)}</div>
                <div class="scanner-price-facts">
                    <span class="${stock <= 0 ? 'danger' : ''}">คงเหลือ ${stock} ${unitLabel}</span>
                    ${packQty > 1 ? `<span>ประมาณ ${Math.floor(stock / packQty)} กล่อง ${stock % packQty} ${unitLabel}</span>` : ''}
                    ${product.location ? `<span>จุดวาง: ${Utils.escapeHTML(product.location)}</span>` : ''}
                </div>
                ${App.renderPriceComparisonHtml(product)}
                <div class="scanner-price-quick-bill">
                    <div><small>รายการนี้</small><strong>${quickQty} ${unitLabel}</strong></div>
                    <div class="scanner-price-stepper">
                        <button type="button" onclick="App.updatePriceCheckItem('${product.id}', -1)" aria-label="ลดจำนวน">−</button>
                        <button type="button" onclick="App.updatePriceCheckItem('${product.id}', 1)" aria-label="เพิ่มจำนวน">+</button>
                    </div>
                    <div class="scanner-price-total"><small>${quickCount} ชิ้น · ยอดรวม</small><strong>${Utils.formatCurrency(quickTotal)}</strong></div>
                </div>
                <div class="scanner-price-actions">
                    <button type="button" class="scanner-price-reset" onclick="App.clearPriceCheckCart()">เริ่มยอดใหม่</button>
                    <button type="button" class="primary-btn" onclick="App.startPriceCheckCheckout()">รับเงิน</button>
                </div>
                <button type="button" class="scanner-price-ready" onclick="App.closeModals()"><span class="material-symbols-rounded">barcode_scanner</span> พร้อมสแกนชิ้นต่อไป (<span id="price-check-countdown">3</span>วิ)</button>
            </div>`;
        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
        if (!options.skipSpeech) App.speakPrice(price, true);
        App.startPriceCheckCountdown(3);
    },

    showScannerPriceNotFound: (barcode) => {
        App.closeModals({ preserveScannerCooldown: true });
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('price-check-modal');
        modal.className = 'modal scanner-price-result scanner-price-not-found';
        modal.innerHTML = `
            <div class="scanner-price-mode-badge"><span class="material-symbols-rounded">price_check</span> โหมดเช็กราคา · ไม่เข้าบิล</div>
            <button class="scanner-price-close" type="button" onclick="App.closeModals()" aria-label="ปิด"><span class="material-symbols-rounded">close</span></button>
            <div class="scanner-price-image"><span class="material-symbols-rounded">barcode_off</span></div>
            <div class="scanner-price-body">
                <div class="scanner-price-name">ไม่พบสินค้าในสต็อก</div>
                <div class="scanner-price-code">อ่านได้: ${Utils.escapeHTML(barcode)}</div>
                <button type="button" class="scanner-price-ready" onclick="App.closeModals()"><span class="material-symbols-rounded">barcode_scanner</span> สแกนใหม่ได้ทันที (<span id="price-check-countdown">3</span>วิ)</button>
            </div>`;
        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');
        App.startPriceCheckCountdown(3);
    },

    showPriceCheckModal: () => {
        App.closeModals(); // Prevent Overlap
        const overlay = document.getElementById('modal-overlay');
        const modal = document.getElementById('price-check-modal');
        
        // Make modal larger for better visibility
        modal.style.maxWidth = "800px";
        modal.style.width = "95%";
        modal.style.padding = "0";
        modal.style.overflow = "hidden";
        modal.style.borderRadius = "16px";
        
        modal.innerHTML = `
            <div style="display:flex; flex-direction:column; height: 80vh; max-height: 700px;">
                <div style="background:var(--primary-color); color:white; padding:15px 20px; display:flex; align-items:center; justify-content:space-between;">
                    <div style="display:flex; align-items:center; gap:10px;">
                        <span class="material-symbols-rounded" style="font-size:32px;">price_check</span>
                        <div>
                            <h2 style="margin:0; color:white; font-size:20px;">เช็คราคาสินค้า (Check Price)</h2>
                        </div>
                    </div>
                    <button onclick="App.closeModals()" style="background:transparent; border:none; color:white; cursor:pointer; padding:5px;">
                        <span class="material-symbols-rounded" style="font-size:32px;">close</span>
                    </button>
                </div>
                
                <div style="padding:20px; text-align:center; flex-shrink:0; background:white; border-bottom:1px solid #eee;">
                    <input type="text" id="check-input" style="font-size:24px; padding:15px; width:100%; max-width:500px; text-align:center; border:2px solid var(--primary-color); border-radius:12px; box-shadow:var(--shadow-sm);" autofocus placeholder="สแกนบาร์โค้ดตรงนี้...">
                </div>
                
                <div id="check-result" style="flex:1; padding:20px; display:flex; flex-direction:column; align-items:center; justify-content:center; background:#f9f9f9; overflow-y:auto;">
                    <div style="color:#aaa; font-size:20px; text-align:center;">
                        <span class="material-symbols-rounded" style="font-size:64px; opacity:0.5; margin-bottom:10px; display:block;">barcode_scanner</span>
                        รอรับการสแกนบาร์โค้ด...
                    </div>
                </div>
            </div>
        `;
        overlay.classList.remove('hidden');
        modal.classList.remove('hidden');

        const input = document.getElementById('check-input');
        const result = document.getElementById('check-result');
        input.focus();

        // Blur global search to avoid conflict
        App.elements.globalSearch.blur();

        let timeout;
        input.addEventListener('input', (e) => {
            clearTimeout(timeout);
            timeout = setTimeout(() => {
                const val = e.target.value.trim();
                if (!val) { 
                    result.innerHTML = `
                        <div style="color:#aaa; font-size:20px; text-align:center;">
                            <span class="material-symbols-rounded" style="font-size:64px; opacity:0.5; margin-bottom:10px; display:block;">barcode_scanner</span>
                            รอรับการสแกนบาร์โค้ด...
                        </div>`; 
                    return; 
                }

                const match = DB.getProductByBarcode(val);
                const product = match ? match.product : App.state.products.find(p => p.name.includes(val) || p.barcode === val);

                if (product) {
                    const isOutOfStock = product.stock <= 0;
                    const stockColor = isOutOfStock ? '#d32f2f' : (product.stock < 5 ? '#f57c00' : '#388e3c');
                    const stockText = isOutOfStock ? 'สินค้าหมดสต็อก' : `คงเหลือ: ${product.stock} ${product.unitLabel || product.unit || 'ชิ้น'}`;
                    const stockIcon = isOutOfStock ? 'error' : 'inventory_2';
                    
                    result.innerHTML = `
                        <div style="display:flex; flex-direction:column; align-items:center; justify-content:center; width:100%; text-align:center; animation: fadeIn 0.2s ease-out;">
                            ${product.image && product.image.startsWith('data:image/') ? `<img src="${Utils.escapeHTML(product.image)}" style="max-height:200px; max-width:100%; object-fit:contain; border-radius:12px; margin-bottom:15px; box-shadow:var(--shadow-sm);">` : `<div style="width:120px; height:120px; background:#e0e0e0; border-radius:12px; display:flex; align-items:center; justify-content:center; margin-bottom:15px;"><span class="material-symbols-rounded" style="font-size:48px; color:#999;">image_not_supported</span></div>`}
                            
                            <div style="font-size:clamp(22px, 5vw, 36px); font-weight:bold; color:#333; margin-bottom:5px; line-height:1.3;">${Utils.escapeHTML(product.name)}</div>
                            <div style="font-size:16px; color:#666; margin-bottom:10px;">บาร์โค้ด: ${product.barcode}</div>
                            
                            <div style="font-size:clamp(56px, 14vw, 95px); font-weight:900; color:var(--primary-color); line-height:1; margin-bottom:10px; text-shadow: 1px 1px 2px rgba(0,0,0,0.1);">
                                ${Utils.formatCurrency(product.price)}
                            </div>
                            
                            <div style="margin-bottom:12px; width:100%; max-width:400px;">
                                ${App.renderPriceComparisonHtml(product)}
                            </div>

                            <div style="display:inline-flex; align-items:center; gap:8px; padding:12px 24px; border-radius:30px; background:${stockColor}20; color:${stockColor}; font-size:clamp(16px, 3vw, 22px); font-weight:bold;">
                                <span class="material-symbols-rounded" style="font-size:28px;">${stockIcon}</span>
                                ${stockText}
                            </div>
                        </div>
                    `;
                    App.speakPrice(product.price, true);
                    input.value = ''; // clear for next scan
                    input.focus();
                } else {
                    result.innerHTML = `
                        <div style="display:flex; flex-direction:column; align-items:center; color:#d32f2f; text-align:center;">
                            <span class="material-symbols-rounded" style="font-size:80px; margin-bottom:15px;">search_off</span>
                            <div style="font-size:28px; font-weight:bold;">ไม่พบสินค้า</div>
                            <div style="font-size:18px; margin-top:10px; color:#666;">รหัส: "${Utils.escapeHTML(val)}"<br>ลองค้นหาด้วยชื่อ หรือตรวจสอบบาร์โค้ดอีกครั้ง</div>
                        </div>
                    `;
                }
            }, 250);
        });
    },
    
    closeModals: (options = {}) => {
        if (App._priceCheckTimer) {
            clearInterval(App._priceCheckTimer);
            App._priceCheckTimer = null;
        }
        document.getElementById('modal-overlay').classList.add('hidden');
        document.querySelectorAll('.modal').forEach(m => {
            m.classList.add('hidden');
            if (m.id !== 'security-modal' && m.id !== 'confirmation-modal' && m.id !== 'table-detail-modal' && m.id !== 'login-modal') {
                m.innerHTML = '';
            }
        });
        if (App.state.cameraScanner.active && !options.preserveScannerCooldown) {
            if (options.autoClosed) {
                App.state.cameraScanner.lastAt = Date.now();
            } else {
                App.state.cameraScanner.lastCode = null;
                App.state.cameraScanner.lastAt = 0;
            }
            App.setCameraScannerStatus('พร้อมสแกน', 'ok');
        }
    },

    // --- APPROVALS VIEW ---
    renderApprovalsView: async (container) => {
        container.innerHTML = `<div style="padding:20px;"><h2>รายการรออนุมัติ</h2><p>กำลังโหลดข้อมูล...</p></div>`;
        if (typeof dbFirestore === 'undefined' || !dbFirestore) {
            container.innerHTML = `<div style="padding:20px;"><h2>รายการรออนุมัติ</h2><p>ไม่ได้เชื่อมต่อคลาวด์</p></div>`;
            return;
        }

        try {
            const snapshot = await dbFirestore.collection('pending_approvals').orderBy('timestamp', 'desc').get();
            if (snapshot.empty) {
                container.innerHTML = `<div style="padding:20px;"><h2>รายการรออนุมัติ</h2><p>ไม่มีรายการรออนุมัติ</p></div>`;
                return;
            }

            let html = `<div style="padding:20px;"><h2>รายการรออนุมัติ</h2>
                <div style="display:flex; flex-direction:column; gap:15px; margin-top:20px;">`;

            snapshot.forEach(doc => {
                const data = doc.data();
                const typeText = data.type === 'EDIT_PRICE' ? 'ขอแก้ไขราคา' : 'ขอเพิ่มสินค้าใหม่';
                
                html += `<div style="background:white; padding:15px; border-radius:8px; box-shadow:var(--shadow-sm); display:flex; justify-content:space-between; align-items:center;">
                    <div>
                        <div style="font-weight:bold; font-size:16px;">${typeText} - ${data.data.name}</div>
                        <div style="color:#666; font-size:14px; margin-top:5px;">
                            ${data.type === 'EDIT_PRICE' ? `ขอเปลี่ยนจาก <b>${data.data.oldPrice}</b> เป็น <b>${data.data.newPrice}</b> บาท` : `เพิ่มสินค้าบาร์โค้ด: ${data.data.barcode} ราคา: ${data.data.price}`}
                        </div>
                        <div style="color:#999; font-size:12px; margin-top:5px;">โดยพนักงาน: ${data.requestedBy}</div>
                    </div>
                    <div style="display:flex; gap:10px;">
                        <button class="primary-btn" onclick="App.approvePending('${doc.id}')" style="padding:8px 15px;">อนุมัติ</button>
                        <button class="secondary-btn" onclick="App.rejectPending('${doc.id}')" style="padding:8px 15px; border-color:#ffcdd2; color:#d32f2f;">ปฏิเสธ</button>
                    </div>
                </div>`;
            });

            html += `</div></div>`;
            container.innerHTML = html;

        } catch (e) {
            console.error(e);
            container.innerHTML = `<div style="padding:20px;"><h2>รายการรออนุมัติ</h2><p>เกิดข้อผิดพลาดในการโหลดข้อมูล: ${e.message}</p></div>`;
        }
    },

    approvePending: async (docId) => {
        if (!confirm("ยืนยันการอนุมัติคำขอนี้ใช่หรือไม่?")) return;
        try {
            const docRef = dbFirestore.collection('pending_approvals').doc(docId);
            const doc = await docRef.get();
            if (doc.exists) {
                const req = doc.data();
                if (req.type === 'EDIT_PRICE') {
                    const products = DB.getProducts();
                    const idx = products.findIndex(p => p.id === req.data.id);
                    if (idx >= 0) {
                        products[idx].price = req.data.newPrice;
                        DB.saveProduct(products[idx]);
                    }
                } else if (req.type === 'ADD_PRODUCT') {
                    DB.saveProduct(req.data);
                }
                await docRef.delete();
                App.alert("อนุมัติสำเร็จ!");
                App.renderApprovalsView(document.getElementById('view-container'));
            }
        } catch (e) {
            App.alert("เกิดข้อผิดพลาด: " + e.message);
        }
    },

    rejectPending: async (docId) => {
        if (!confirm("ต้องการปฏิเสธและลบคำขอนี้ทิ้งใช่หรือไม่?")) return;
        try {
            await dbFirestore.collection('pending_approvals').doc(docId).delete();
            App.alert("ลบคำขอสำเร็จ!");
            App.renderApprovalsView(document.getElementById('view-container'));
        } catch (e) {
            App.alert("เกิดข้อผิดพลาด: " + e.message);
        }
    },

    checkDeliveryAlerts: () => {
        const parkedBills = DB.getParkedCarts();
        const deliveryBills = parkedBills.filter(b => b.deliveryTime);
        if (deliveryBills.length === 0) return;

        let hasUrgent = false;
        let hasOverdue = false;

        deliveryBills.forEach(bill => {
            const timeDiff = new Date(bill.deliveryTime) - new Date();
            const minsLeft = Math.floor(timeDiff / 60000);

            if (minsLeft < 0) hasOverdue = true;
            else if (minsLeft <= 15) hasUrgent = true;
        });

        // Flash or alert based on severity
        const tablesNavBtn = document.querySelector('[data-view="tables"]');
        if (tablesNavBtn) {
            // Remove old classes
            tablesNavBtn.classList.remove('alert-urgent', 'alert-overdue');

            if (hasOverdue) {
                tablesNavBtn.classList.add('alert-overdue');
                // Optional: Play sound or show toast
            } else if (hasUrgent) {
                tablesNavBtn.classList.add('alert-urgent');
            }
        }
    },

    // --- Dedicated Voice Price Assistant Kiosk (หน้าเฉพาะผู้ช่วยฟังเสียงบอกราคา & ประหยัดแบต OLED) ---
    voiceKioskState: {
        active: false,
        listening: false,
        sleeping: false,
        settingsOpen: false,
        currentProduct: null,
        currentMatches: [],
        lastTranscript: '',
        lastError: '',
        lastMatchedKey: '',
        lastMatchedAt: 0,
        lastActivityAt: 0,
        recognition: null,
        popupTimer: null,
        popupCountdownInterval: null,
        popupRemainingSec: 0,
        popupDurationSec: 8,
        popupTouchPaused: false,
        popupElapsedBeforePauseMs: 0,
        popupStartedAt: 0,
        touchResumeTimeout: null,
        watchdogInterval: null,
        lastMicEventAt: 0,
        sleepTimer: null,
        wakeLock: null,
        audioCtx: null,
        micStream: null,
        analyser: null,
        vadInterval: null
    },

    openVoiceKiosk: () => {
        if (DB.getSettings().microphoneEnabled === false) {
            App.alert('ปิดการใช้ไมโครโฟนไว้ในเมนูบัญชี\nแตะแถบบัญชีแล้วเปิด “ค้นหาด้วยเสียง” ก่อนครับ');
            return;
        }
        if (App.state.cameraScanner && App.state.cameraScanner.active) {
            App.closeCameraScanner();
        }
        App.closeModals();
        if (App.state.voiceListening) {
            App.state.voiceListening = false;
            try { App.voiceRecognition?.abort(); } catch (_) {}
            App.voiceRecognition = null;
            App.updateVoiceSearchButton();
        }
        if ('speechSynthesis' in window) {
            try { window.speechSynthesis.cancel(); } catch (_) {}
        }

        const vk = App.voiceKioskState;
        vk.active = true;
        vk.sleeping = false;
        vk.settingsOpen = false;
        vk.currentProduct = null;
        vk.currentMatches = [];
        vk.lastTranscript = '';
        vk.lastError = '';
        vk.audioCaptureRetryCount = 0;
        vk.iosDictationMode = false;
        vk.lastMatchedKey = '';
        vk.lastMatchedAt = 0;
        vk.lastActivityAt = Date.now();
        vk.lastMicEventAt = Date.now();

        const overlay = document.getElementById('voice-kiosk-overlay');
        if (!overlay) return;
        overlay.classList.remove('hidden');

        App.renderVoiceKiosk();
        App.startVoiceKioskListening();
        App.startVoiceKioskWatchdog();
    },

    closeVoiceKiosk: async () => {
        const vk = App.voiceKioskState;
        vk.active = false;
        vk.listening = false;
        vk.sleeping = false;
        vk.currentProduct = null;
        vk.currentMatches = [];
        clearTimeout(vk.popupTimer);
        clearInterval(vk.popupCountdownInterval);
        clearTimeout(vk.touchResumeTimeout);
        clearTimeout(vk.sleepTimer);
        clearInterval(vk.watchdogInterval);
        vk.watchdogInterval = null;
        App.stopVoiceKioskAutoWakeMic();
        if (vk.recognition) {
            try { vk.recognition.onend = null; vk.recognition.abort(); } catch (_) {}
            vk.recognition = null;
        }
        if (vk.wakeLock && !vk.wakeLock.released) {
            try { await vk.wakeLock.release(); } catch (_) {}
        }
        vk.wakeLock = null;
        const overlay = document.getElementById('voice-kiosk-overlay');
        if (overlay) {
            overlay.classList.add('hidden');
            overlay.innerHTML = '';
        }
    },

    startVoiceKioskWatchdog: () => {
        const vk = App.voiceKioskState;
        clearInterval(vk.watchdogInterval);
        vk.watchdogInterval = setInterval(() => {
            if (!vk.active || vk.sleeping || vk.iosDictationMode || document.visibilityState !== 'visible') return;
            // Don't interrupt while TTS is actively speaking
            if ('speechSynthesis' in window && window.speechSynthesis.speaking) {
                vk.lastMicEventAt = Date.now();
                return;
            }
            const now = Date.now();
            // If recognition object vanished or hasn't fired any event for >9 seconds, recycle it cleanly
            if (!vk.recognition || (!vk.listening && now - vk.lastMicEventAt > 2500)) {
                App.startVoiceKioskListening(true);
            } else if (now - vk.lastMicEventAt > 9500) {
                // Prevent iOS Safari zombie session (says listening=true but silently stopped capturing)
                try {
                    vk.recognition.onend = null;
                    vk.recognition.stop();
                } catch (_) {}
                vk.recognition = null;
                vk.listening = false;
                setTimeout(() => {
                    if (vk.active && !vk.sleeping && !vk.iosDictationMode) App.startVoiceKioskListening(true);
                }, 380);
            }
        }, 2400);
    },

    requestVoiceKioskWakeLock: async () => {
        const vk = App.voiceKioskState;
        if (!vk.active || vk.sleeping || document.visibilityState !== 'visible') return;
        if (!('wakeLock' in navigator)) return;
        try {
            if (vk.wakeLock && !vk.wakeLock.released) return;
            vk.wakeLock = await navigator.wakeLock.request('screen');
            vk.wakeLock.addEventListener('release', () => { vk.wakeLock = null; });
        } catch (_) {}
    },

    releaseVoiceKioskWakeLock: async () => {
        const vk = App.voiceKioskState;
        if (vk.wakeLock && !vk.wakeLock.released) {
            try { await vk.wakeLock.release(); } catch (_) {}
        }
        vk.wakeLock = null;
    },

    resetVoiceKioskSleepTimer: () => {
        const vk = App.voiceKioskState;
        clearTimeout(vk.sleepTimer);
        if (!vk.active || vk.sleeping) return;
        vk.lastActivityAt = Date.now();
        const sleepMin = Number(DB.getSettings().voiceKioskSleepAfterMin);
        const mins = Number.isFinite(sleepMin) ? sleepMin : 2;
        if (mins <= 0) return; // 0 = ไม่พักอัตโนมัติ (ฟังตลอด)
        vk.sleepTimer = setTimeout(() => {
            App.enterVoiceKioskSleep();
        }, mins * 60 * 1000);
    },

    enterVoiceKioskSleep: async () => {
        const vk = App.voiceKioskState;
        if (!vk.active || vk.sleeping) return;
        vk.sleeping = true;
        vk.listening = false;
        clearTimeout(vk.sleepTimer);
        if (vk.recognition) {
            try { vk.recognition.onend = null; vk.recognition.abort(); } catch (_) {}
            vk.recognition = null;
        }
        // Release screen wake lock so the device saves battery / dims screen
        await App.releaseVoiceKioskWakeLock();
        App.renderVoiceKiosk();

        // If Auto-Wake by voice energy is enabled, start lightweight low-power detector
        if (DB.getSettings().voiceKioskAutoWakeMic !== false) {
            App.startVoiceKioskAutoWakeMic();
        }
    },

    wakeVoiceKiosk: () => {
        const vk = App.voiceKioskState;
        if (!vk.active) return;
        App.stopVoiceKioskAutoWakeMic();
        vk.sleeping = false;
        vk.lastError = '';
        vk.lastActivityAt = Date.now();
        App.renderVoiceKiosk();
        App.startVoiceKioskListening();
    },

    startVoiceKioskAutoWakeMic: async () => {
        const vk = App.voiceKioskState;
        App.stopVoiceKioskAutoWakeMic();
        if (!vk.active || !vk.sleeping) return;
        if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) return;
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
                video: false
            });
            if (!vk.active || !vk.sleeping) {
                stream.getTracks().forEach(t => t.stop());
                return;
            }
            const AudioCtx = window.AudioContext || window.webkitAudioContext;
            if (!AudioCtx) {
                stream.getTracks().forEach(t => t.stop());
                return;
            }
            const ctx = new AudioCtx();
            const source = ctx.createMediaStreamSource(stream);
            const analyser = ctx.createAnalyser();
            analyser.fftSize = 256;
            source.connect(analyser);

            vk.micStream = stream;
            vk.audioCtx = ctx;
            vk.analyser = analyser;
            const data = new Uint8Array(analyser.frequencyBinCount);

            // Poll only 3 times per second (very low CPU/battery) for a clear voice spike
            vk.vadInterval = setInterval(() => {
                if (!vk.active || !vk.sleeping || !vk.analyser) return;
                vk.analyser.getByteTimeDomainData(data);
                let maxDeviation = 0;
                for (let i = 0; i < data.length; i++) {
                    const dev = Math.abs(data[i] - 128);
                    if (dev > maxDeviation) maxDeviation = dev;
                }
                // Threshold ~36 out of 128 (~28% amplitude) wakes the speech recognizer automatically
                if (maxDeviation >= 36) {
                    App.wakeVoiceKiosk();
                }
            }, 340);
        } catch (_) {}
    },

    stopVoiceKioskAutoWakeMic: () => {
        const vk = App.voiceKioskState;
        if (vk.vadInterval) {
            clearInterval(vk.vadInterval);
            vk.vadInterval = null;
        }
        if (vk.micStream) {
            try { vk.micStream.getTracks().forEach(t => t.stop()); } catch (_) {}
            vk.micStream = null;
        }
        if (vk.audioCtx) {
            try { vk.audioCtx.close(); } catch (_) {}
            vk.audioCtx = null;
        }
        vk.analyser = null;
    },

    startVoiceKioskListening: (forceRestart = false) => {
        const vk = App.voiceKioskState;
        if (!vk.active || vk.sleeping) return;

        App.stopVoiceKioskAutoWakeMic();
        App.resetVoiceKioskSleepTimer();

        const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
        if (!SpeechRecognition) {
            vk.listening = false;
            vk.lastError = 'เบราว์เซอร์นี้ไม่รองรับการแปลงเสียงพูด กรุณาใช้ช่องพิมพ์/ไมค์คีย์บอร์ดด้านล่าง';
            App.renderVoiceKiosk();
            return;
        }

        if (!forceRestart && vk.listening && vk.recognition) {
            return;
        }

        if (vk.recognition) {
            try {
                vk.recognition.onend = null;
                vk.recognition.onerror = null;
                vk.recognition.onresult = null;
                vk.recognition.stop();
            } catch (_) {}
            vk.recognition = null;
        }

        const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
            (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

        const recognition = new SpeechRecognition();
        vk.recognition = recognition;
        vk.lastError = '';
        vk.lastMicEventAt = Date.now();
        recognition.lang = 'th-TH';
        recognition.interimResults = true;
        recognition.maxAlternatives = 3;
        recognition.continuous = !isIOS;

        recognition.onstart = () => {
            vk.listening = true;
            vk.lastError = '';
            vk.audioCaptureRetryCount = 0;
            vk.iosDictationMode = false;
            vk.lastMicEventAt = Date.now();
            App.updateVoiceKioskStatusUI();
        };

        recognition.onaudiostart = () => {
            vk.listening = true;
            vk.audioCaptureRetryCount = 0;
            vk.lastMicEventAt = Date.now();
            App.updateVoiceKioskStatusUI();
        };

        recognition.onsoundstart = () => {
            vk.lastMicEventAt = Date.now();
            const transcriptEl = document.getElementById('vk-transcript-text');
            if (transcriptEl && !vk.lastTranscript) {
                transcriptEl.textContent = '🎙️ กำลังรับเสียงพูด...';
            }
        };

        recognition.onend = () => {
            if (vk.recognition === recognition) vk.recognition = null;
            vk.lastMicEventAt = Date.now();
            if (vk.active && !vk.sleeping && document.visibilityState === 'visible') {
                if (vk.iosDictationMode || (vk.lastError && (vk.lastError.includes('ไม่อนุญาต') || vk.lastError.includes('คีย์บอร์ด')))) {
                    vk.listening = false;
                    App.updateVoiceKioskStatusUI();
                    return;
                }
                setTimeout(() => {
                    if (vk.active && !vk.sleeping && !vk.iosDictationMode) App.startVoiceKioskListening(true);
                }, isIOS ? 380 : 120);
            } else {
                vk.listening = false;
                App.updateVoiceKioskStatusUI();
            }
        };

        recognition.onerror = (event) => {
            const err = event?.error || '';
            if (err === 'not-allowed' || err === 'service-not-allowed') {
                vk.listening = false;
                vk.iosDictationMode = true;
                vk.lastError = '📱 โหมดป้อนเสียงผ่านไมค์คีย์บอร์ด (แตะปุ่มไมค์ 🎙️ มุมขวาล่างของคีย์บอร์ด แล้วพูดชื่อสินค้าได้เลย)';
                App.updateVoiceKioskStatusUI();
                const transcriptEl = document.getElementById('vk-transcript-text');
                if (transcriptEl) transcriptEl.textContent = vk.lastError;
                setTimeout(() => App.focusVoiceKioskDictationInput(), 120);
            } else if (err === 'audio-capture') {
                vk.listening = false;
                vk.audioCaptureRetryCount = (vk.audioCaptureRetryCount || 0) + 1;
                if (vk.audioCaptureRetryCount <= 2) {
                    // iOS Safari hadn't finished releasing the mic from the previous session — wait 700ms and retry cleanly
                    vk.lastError = '🔄 กำลังรีเซ็ตช่องสัญญาณไมโครโฟนอัตโนมัติ...';
                    const transcriptEl = document.getElementById('vk-transcript-text');
                    if (transcriptEl) transcriptEl.textContent = vk.lastError;
                    App.updateVoiceKioskStatusUI();
                    setTimeout(() => {
                        if (vk.active && !vk.sleeping && !vk.recognition) {
                            App.startVoiceKioskListening();
                        }
                    }, 750);
                } else {
                    // Fallback to iOS Native Keyboard Dictation which works 100% of the time even when WebKit blocks web SpeechRecognition
                    vk.iosDictationMode = true;
                    vk.lastError = '📱 iPhone บล็อกไมค์เว็บชั่วคราว — ระบบเปิดช่องรับเสียงด้านล่างให้แล้ว กดปุ่มรูปไมค์ 🎙️ บนคีย์บอร์ด iPhone แล้วพูดชื่อสินค้าได้เลยครับ!';
                    App.updateVoiceKioskStatusUI();
                    const transcriptEl = document.getElementById('vk-transcript-text');
                    if (transcriptEl) transcriptEl.textContent = vk.lastError;
                    setTimeout(() => App.focusVoiceKioskDictationInput(), 150);
                }
            } else if (err === 'network') {
                vk.lastError = '⚠️ ระบบแปลเสียงต้องการอินเทอร์เน็ต กรุณาตรวจสอบสัญญาณ';
                const transcriptEl = document.getElementById('vk-transcript-text');
                if (transcriptEl) transcriptEl.textContent = vk.lastError;
            }
        };

        recognition.onresult = (event) => {
            vk.lastMicEventAt = Date.now();
            let latestTranscript = '';
            let isFinal = false;
            const results = event.results || [];
            if (results.length > 0) {
                const lastRes = results[results.length - 1];
                isFinal = Boolean(lastRes?.isFinal);
                latestTranscript = String(lastRes?.[0]?.transcript || '').trim();
            }
            if (!latestTranscript) {
                latestTranscript = Array.from(results)
                    .slice(event.resultIndex || 0)
                    .map(r => r?.[0]?.transcript || '')
                    .join(' ')
                    .trim();
            }
            if (!latestTranscript) return;
            App.handleVoiceKioskTranscript(latestTranscript, isFinal);
        };

        // Call recognition.start() synchronously before any async wakeLock promise!
        try {
            recognition.start();
            vk.listening = true;
            App.updateVoiceKioskStatusUI();
        } catch (err) {
            vk.listening = false;
            App.updateVoiceKioskStatusUI();
        }

        // Request screen wake lock asynchronously AFTER recognition.start()
        App.requestVoiceKioskWakeLock();
    },

    normalizeThaiVoiceText: (str) => {
        return String(str || '')
            .toLowerCase()
            .replace(/หนึ่ง/g, '1')
            .replace(/สอง/g, '2')
            .replace(/สาม/g, '3')
            .replace(/สี่/g, '4')
            .replace(/ห้า/g, '5')
            .replace(/หก/g, '6')
            .replace(/เจ็ด/g, '7')
            .replace(/แปด/g, '8')
            .replace(/เก้า/g, '9')
            .replace(/ศูนย์/g, '0')
            .replace(/สิบ/g, '10')
            .replace(/[()\[\]{}"'.,\-_/\\]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();
    },

    matchProductsFromVoiceTranscript: (rawSpeech) => {
        const raw = App.normalizeThaiVoiceText(rawSpeech);
        if (!raw) return [];

        // Strip common polite particles & question words so product name stands out
        const cleaned = raw
            .replace(/ราคาเท่าไหร่|เท่าไหร่|กี่บาท|บาท|ครับ|ค่ะ|คะ|จ๊ะ|พี่|ป้า|ลุง|น้า|อา|เอา|ขอ|ซื้อ|หน่อย|ซิ|ดู|เช็กราคา|เช็คราคา/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        const query = cleaned || raw;
        if (!query) return [];
        const queryCompact = query.replace(/\s+/g, '');

        const products = App.state.products?.length ? App.state.products : DB.getProducts();
        if (!products || !products.length) return [];

        const tokens = query.split(' ').filter(t => t.length >= 1);
        const scored = [];

        for (let i = 0; i < products.length; i++) {
            const p = products[i];
            const pName = App.normalizeThaiVoiceText(p.name || '');
            const pGroup = App.normalizeThaiVoiceText(p.group || '');
            if (!pName) continue;
            const pNameCompact = pName.replace(/\s+/g, '');
            const pGroupCompact = pGroup.replace(/\s+/g, '');
            const pBarcode = String(p.barcode || '').trim().toLowerCase();

            let score = 0;
            if (pName === query || pNameCompact === queryCompact || (pBarcode && pBarcode === queryCompact)) {
                score = 1500 + pName.length;
            } else if (pGroupCompact && pGroupCompact === queryCompact) {
                // Exact category match (e.g. "สบู่") -> show all products in this category!
                score = 950;
            } else if (pNameCompact.startsWith(queryCompact) && queryCompact.length >= 2) {
                score = 900 + queryCompact.length * 10;
            } else if (pNameCompact.includes(queryCompact) && queryCompact.length >= 2) {
                score = 820 + queryCompact.length * 10;
            } else if (pGroupCompact && pGroupCompact.includes(queryCompact) && queryCompact.length >= 2) {
                score = 780 + queryCompact.length * 8;
            } else if (queryCompact.includes(pNameCompact) && pNameCompact.length >= 2) {
                // User spoke a sentence containing the full product name
                score = 860 + pNameCompact.length * 12;
            } else if (tokens.length > 0) {
                let matchedTokens = 0;
                let tokenChars = 0;
                for (const tk of tokens) {
                    if (tk.length >= 2 && (pNameCompact.includes(tk) || pGroupCompact.includes(tk))) {
                        matchedTokens++;
                        tokenChars += tk.length;
                    } else if (/^\d+$/.test(tk) && pName.split(' ').includes(tk)) {
                        matchedTokens++;
                        tokenChars += 2;
                    }
                }
                if (matchedTokens > 0) {
                    score = matchedTokens * 140 + tokenChars * 10;
                }
            }

            if (score >= 130) {
                scored.push({ product: p, score });
            }
        }

        scored.sort((a, b) => b.score - a.score || String(a.product.name || '').localeCompare(String(b.product.name || ''), 'th'));
        if (!scored.length) return [];

        const topScore = scored[0].score;
        // If there is a unique exact match (score >= 1500) and the second item isn't also an exact match or substring extension, check if user asked a broad term
        // When user says "สบู่", every soap product has pNameCompact.includes("สบู่") (score ~820-950). Return all matching items!
        if (topScore >= 1500) {
            const alsoContaining = scored.filter(s => s.score >= 780);
            if (alsoContaining.length > 1 && queryCompact.length <= 8) {
                return alsoContaining.slice(0, 30).map(s => s.product);
            }
            return [scored[0].product];
        }

        const strongMatches = scored.filter(s => s.score >= Math.max(240, topScore - 180));
        return (strongMatches.length ? strongMatches : [scored[0]]).slice(0, 30).map(s => s.product);
    },

    matchProductFromVoiceTranscript: (rawSpeech) => {
        const matches = App.matchProductsFromVoiceTranscript(rawSpeech);
        return matches.length > 0 ? matches[0] : null;
    },

    handleVoiceKioskTranscript: (spokenText, isFinal = false) => {
        const vk = App.voiceKioskState;
        if (!vk.active) return;

        vk.lastTranscript = spokenText;
        App.resetVoiceKioskSleepTimer();

        const transcriptEl = document.getElementById('vk-transcript-text');
        if (transcriptEl) {
            transcriptEl.textContent = `🎙️ ได้ยิน: “${spokenText}”`;
        }

        const matches = App.matchProductsFromVoiceTranscript(spokenText);
        if (!matches.length) {
            if (transcriptEl) {
                transcriptEl.textContent = `🎙️ ได้ยิน: “${spokenText}” (ยังไม่พบชื่อสินค้าที่ตรงกัน)`;
            }
            return;
        }

        const now = Date.now();
        const idsKey = matches.map(m => m.id).join(',');
        const matchKey = `${idsKey}:${spokenText}`;
        if (vk.lastMatchedKey === matchKey && (now - vk.lastMatchedAt < 2000) && !isFinal) {
            return;
        }

        vk.lastMatchedKey = matchKey;
        vk.lastMatchedAt = now;
        if (matches.length === 1) {
            App.showVoiceKioskProductPopup(matches[0]);
        } else {
            App.showVoiceKioskMatchesPopup(matches, spokenText);
        }
    },

    speakVoiceKioskProduct: (product) => {
        if (!product) return;
        const mode = DB.getSettings().voiceKioskSpeechMode || 'name_price';
        if (mode === 'mute') return;
        if (!('speechSynthesis' in window)) return;

        try {
            const synth = window.speechSynthesis;
            if (synth.paused) synth.resume();
            synth.cancel();

            const num = Number(product.price) || 0;
            const priceStr = `${num % 1 === 0 ? num : Utils.formatCurrency(num)} บาท`;
            const unitStr = product.unitLabel ? ` ต่อ${product.unitLabel}` : '';
            const text = mode === 'price_only'
                ? priceStr
                : `${product.name} ราคา ${priceStr}${unitStr}`;

            clearTimeout(App._vkSpeechTimer);
            App._vkSpeechTimer = setTimeout(() => {
                try {
                    if (synth.paused) synth.resume();
                    const utterance = new SpeechSynthesisUtterance(text);
                    utterance.lang = 'th-TH';
                    utterance.rate = 1.03;
                    utterance.pitch = 1.0;
                    utterance.volume = 1.0;

                    const voices = synth.getVoices ? synth.getVoices() : [];
                    const thaiVoice = voices.find(v => v.lang && (v.lang.toLowerCase().startsWith('th') || v.lang.toLowerCase().includes('th')));
                    if (thaiVoice) utterance.voice = thaiVoice;

                    // Pause SpeechRecognition while TTS is speaking so the mic doesn't hear itself or get killed by iOS audio session, then auto-resume when TTS finishes
                    const vk = App.voiceKioskState;
                    if (vk.active && !vk.sleeping && vk.recognition) {
                        try { vk.recognition.abort(); } catch (_) {}
                    }

                    App._currentPriceUtterance = utterance;
                    const resumeMicAfterSpeech = () => {
                        if (App._currentPriceUtterance === utterance) App._currentPriceUtterance = null;
                        if (vk.active && !vk.sleeping) {
                            setTimeout(() => {
                                if (vk.active && !vk.sleeping && !vk.recognition) App.startVoiceKioskListening();
                            }, 150);
                        }
                    };
                    utterance.onend = resumeMicAfterSpeech;
                    utterance.onerror = resumeMicAfterSpeech;
                    synth.speak(utterance);
                } catch (_) {}
            }, 45);
        } catch (_) {}
    },

    startVoiceKioskPopupCountdown: () => {
        const vk = App.voiceKioskState;
        clearTimeout(vk.popupTimer);
        clearInterval(vk.popupCountdownInterval);
        clearTimeout(vk.touchResumeTimeout);

        const durationSetting = Number(DB.getSettings().voiceKioskPopupDurationSec);
        const durationSec = Number.isFinite(durationSetting) ? durationSetting : 8;
        vk.popupDurationSec = durationSec;
        vk.popupRemainingSec = durationSec;
        vk.popupTouchPaused = false;

        if (durationSec <= 0) return;

        const totalMs = durationSec * 1000;
        let lastTickAt = Date.now();
        let remainingMs = totalMs;

        vk.popupCountdownInterval = setInterval(() => {
            if (!vk.active || (!vk.currentProduct && (!vk.currentMatches || !vk.currentMatches.length))) {
                clearInterval(vk.popupCountdownInterval);
                return;
            }
            const now = Date.now();
            if (vk.popupTouchPaused) {
                // While user is touching or scrolling, keep countdown frozen and reset to full duration!
                lastTickAt = now;
                remainingMs = totalMs;
                const fillEl = document.getElementById('vk-popup-timer-fill');
                if (fillEl) fillEl.style.width = '100%';
                const secEl = document.getElementById('vk-popup-sec-label');
                if (secEl) secEl.textContent = '🖐️ หยุดนับเวลาขณะแตะเลื่อนดู';
                return;
            }

            const delta = now - lastTickAt;
            lastTickAt = now;
            remainingMs = Math.max(0, remainingMs - delta);
            vk.popupRemainingSec = Math.ceil(remainingMs / 1000);

            const fillEl = document.getElementById('vk-popup-timer-fill');
            if (fillEl) {
                fillEl.style.width = `${(remainingMs / totalMs) * 100}%`;
            }
            const secEl = document.getElementById('vk-popup-sec-label');
            if (secEl) {
                secEl.textContent = `ค้างอีก ${vk.popupRemainingSec} วิ`;
            }

            if (remainingMs <= 0) {
                clearInterval(vk.popupCountdownInterval);
                vk.currentProduct = null;
                vk.currentMatches = [];
                App.renderVoiceKioskStage();
            }
        }, 100);
    },

    pauseVoiceKioskCountdownOnTouch: () => {
        const vk = App.voiceKioskState;
        if (!vk.active) return;
        App.resetVoiceKioskSleepTimer();
        clearTimeout(vk.touchResumeTimeout);
        vk.popupTouchPaused = true;
    },

    resumeVoiceKioskCountdownAfterTouch: () => {
        const vk = App.voiceKioskState;
        if (!vk.active) return;
        clearTimeout(vk.touchResumeTimeout);
        // Wait 1.2s after the user finishes touching/scrolling before starting the countdown from full duration
        vk.touchResumeTimeout = setTimeout(() => {
            vk.popupTouchPaused = false;
        }, 1200);
    },

    showVoiceKioskProductPopup: (product, fromMultiList = false) => {
        const vk = App.voiceKioskState;
        if (!vk.active || !product) return;

        vk.currentProduct = product;
        if (!fromMultiList) {
            vk.currentMatches = [];
        }

        App.renderVoiceKioskStage();
        App.speakVoiceKioskProduct(product);
        App.startVoiceKioskPopupCountdown();
    },

    showVoiceKioskMatchesPopup: (matches, queryTitle = '') => {
        const vk = App.voiceKioskState;
        if (!vk.active || !Array.isArray(matches) || !matches.length) return;

        vk.currentProduct = null;
        vk.currentMatches = matches;
        vk.currentMatchesTitle = queryTitle;

        App.renderVoiceKioskStage();
        // Speak a short summary if speech is enabled
        const mode = DB.getSettings().voiceKioskSpeechMode || 'name_price';
        if (mode !== 'mute' && 'speechSynthesis' in window) {
            try {
                const synth = window.speechSynthesis;
                if (synth.paused) synth.resume();
                synth.cancel();
                const text = `พบ ${queryTitle} ${matches.length} รายการ เลื่อนดูหรือแตะที่สินค้าเพื่อฟังราคาได้ครับ`;
                const utt = new SpeechSynthesisUtterance(text);
                utt.lang = 'th-TH';
                utt.rate = 1.05;
                if (vk.recognition) { try { vk.recognition.abort(); } catch (_) {} }
                utt.onend = () => {
                    if (vk.active && !vk.sleeping && !vk.recognition) {
                        setTimeout(() => App.startVoiceKioskListening(true), 150);
                    }
                };
                synth.speak(utt);
            } catch (_) {}
        }
        App.startVoiceKioskPopupCountdown();
    },

    backToVoiceKioskMatchesList: () => {
        const vk = App.voiceKioskState;
        if (!vk.currentMatches || vk.currentMatches.length <= 1) {
            App.dismissVoiceKioskPopup();
            return;
        }
        vk.currentProduct = null;
        App.renderVoiceKioskStage();
        App.startVoiceKioskPopupCountdown();
    },

    selectVoiceKioskMatchById: (productId) => {
        const vk = App.voiceKioskState;
        const found = (vk.currentMatches || []).find(p => String(p.id) === String(productId))
            || (App.state.products || []).find(p => String(p.id) === String(productId));
        if (found) {
            App.showVoiceKioskProductPopup(found, true);
        }
    },

    dismissVoiceKioskPopup: () => {
        const vk = App.voiceKioskState;
        clearTimeout(vk.popupTimer);
        clearInterval(vk.popupCountdownInterval);
        clearTimeout(vk.touchResumeTimeout);
        vk.currentProduct = null;
        vk.currentMatches = [];
        App.renderVoiceKioskStage();
    },

    toggleVoiceKioskSettings: () => {
        const vk = App.voiceKioskState;
        vk.settingsOpen = !vk.settingsOpen;
        App.renderVoiceKiosk();
    },

    updateVoiceKioskSetting: async (key, value) => {
        await DB.saveSettings({ [key]: value });
        const vk = App.voiceKioskState;
        if (key === 'voiceKioskSleepAfterMin') {
            App.resetVoiceKioskSleepTimer();
        } else if (key === 'voiceKioskPopupDurationSec' && vk.currentProduct) {
            App.showVoiceKioskProductPopup(vk.currentProduct);
        } else if (key === 'voiceKioskSpeechMode' && vk.currentProduct) {
            App.speakVoiceKioskProduct(vk.currentProduct);
        }
        App.renderVoiceKiosk();
    },

    focusVoiceKioskDictationInput: () => {
        const vk = App.voiceKioskState;
        vk.iosDictationMode = true;
        if (vk.recognition) {
            try { vk.recognition.onend = null; vk.recognition.stop(); } catch (_) {}
            vk.recognition = null;
        }
        vk.listening = false;
        App.updateVoiceKioskStatusUI();
        const inp = document.getElementById('vk-manual-query');
        if (inp) {
            inp.value = '';
            inp.focus();
            inp.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
    },

    onVoiceKioskOrbClick: () => {
        const vk = App.voiceKioskState;
        if (vk.sleeping) {
            App.wakeVoiceKiosk();
            return;
        }
        // Reset retry counters and start listening cleanly
        vk.audioCaptureRetryCount = 0;
        vk.iosDictationMode = false;
        if (vk.listening && vk.recognition) {
            // Already listening — flash a helpful prompt instead of crashing the iOS audio session
            const transcriptEl = document.getElementById('vk-transcript-text');
            if (transcriptEl) transcriptEl.textContent = '🎙️ ไมค์กำลังฟังอยู่ครับ พูดชื่อสินค้าได้เลย! (หรือกดปุ่ม "ใช้ไมค์คีย์บอร์ด iPhone" ด้านล่าง)';
            return;
        }
        App.startVoiceKioskListening();
    },

    updateVoiceKioskStatusUI: () => {
        const vk = App.voiceKioskState;
        const pill = document.getElementById('vk-status-pill');
        if (pill) {
            if (vk.sleeping) {
                pill.className = 'vk-status-pill sleeping';
                pill.innerHTML = `<span class="vk-status-dot"></span> พักประหยัดแบต (แตะหรือพูดเพื่อปลุก)`;
            } else if (vk.listening) {
                pill.className = 'vk-status-pill listening';
                pill.innerHTML = `<span class="vk-status-dot"></span> กำลังฟังชื่อสินค้า...`;
            } else if (vk.iosDictationMode) {
                pill.className = 'vk-status-pill listening';
                pill.innerHTML = `<span class="vk-status-dot"></span> โหมดไมค์คีย์บอร์ดมือถือ`;
            } else {
                pill.className = 'vk-status-pill';
                pill.innerHTML = `<span class="vk-status-dot"></span> ไมค์หยุดพัก (แตะเพื่อเริ่มฟัง)`;
            }
        }
        // Keep center stage orb & heading in sync with pill!
        const orb = document.getElementById('vk-center-orb');
        const orbIcon = document.getElementById('vk-center-orb-icon');
        const heading = document.getElementById('vk-center-heading');
        if (orb && !vk.sleeping) {
            orb.classList.toggle('listening', Boolean(vk.listening || vk.iosDictationMode));
        }
        if (orbIcon && !vk.sleeping) {
            orbIcon.textContent = (vk.listening || vk.iosDictationMode) ? 'mic' : 'mic_off';
        }
        if (heading && !vk.sleeping) {
            heading.textContent = vk.iosDictationMode
                ? 'กดรูปไมค์ 🎙️ บนคีย์บอร์ดมือถือแล้วพูดได้เลย'
                : (vk.listening ? 'พูดชื่อสินค้าเพื่อดูราคาได้เลย' : 'ไมค์หยุดพักอยู่ — แตะวงกลมเพื่อเริ่มฟัง');
        }
    },

    renderVoiceKioskStage: () => {
        const stage = document.getElementById('vk-stage');
        if (!stage) return;
        const vk = App.voiceKioskState;
        const settings = DB.getSettings();
        const durationSec = Number.isFinite(Number(settings.voiceKioskPopupDurationSec)) ? Number(settings.voiceKioskPopupDurationSec) : 8;

        if (vk.currentProduct) {
            const p = vk.currentProduct;
            const unitLabel = p.unitLabel || 'ชิ้น';
            const stock = Number(p.stock) || 0;
            const comp = App.calcPriceComparison(p);
            const hasMultiBack = Array.isArray(vk.currentMatches) && vk.currentMatches.length > 1;

            stage.innerHTML = `
                <div class="vk-product-popup"
                    ontouchstart="App.pauseVoiceKioskCountdownOnTouch()"
                    ontouchmove="App.pauseVoiceKioskCountdownOnTouch()"
                    ontouchend="App.resumeVoiceKioskCountdownAfterTouch()"
                    onmousedown="App.pauseVoiceKioskCountdownOnTouch()"
                    onmouseup="App.resumeVoiceKioskCountdownAfterTouch()"
                    onclick="App.speakVoiceKioskProduct(App.voiceKioskState.currentProduct)">
                    ${durationSec > 0 ? `
                        <div class="vk-popup-timer-bar">
                            <div id="vk-popup-timer-fill" class="vk-popup-timer-fill" style="width:100%;"></div>
                        </div>
                    ` : ''}

                    <div style="width:100%; display:flex; justify-content:space-between; align-items:center; gap:6px; font-size:13px; color:#94a3b8;">
                        ${hasMultiBack ? `
                            <button type="button" onclick="event.stopPropagation(); App.backToVoiceKioskMatchesList();" style="background:#1e293b; color:#38bdf8; border:1px solid #0284c7; border-radius:999px; padding:4px 12px; font-size:13px; font-weight:800; min-height:32px; display:inline-flex; align-items:center; gap:4px;">
                                ← กลับดูทั้งหมด (${vk.currentMatches.length})
                            </button>
                        ` : ''}
                        <span id="vk-popup-sec-label" style="background:rgba(255,255,255,0.08); padding:4px 10px; border-radius:999px; font-weight:700;">
                            ${durationSec > 0 ? `ค้างอีก ${vk.popupRemainingSec || durationSec} วิ` : '📌 แสดงค้างตลอด (จนกว่าจะพูดชื่อใหม่)'}
                        </span>
                        <button type="button" onclick="event.stopPropagation(); App.dismissVoiceKioskPopup();" style="background:rgba(255,255,255,0.1); color:#cbd5e1; border:none; border-radius:999px; padding:4px 12px; font-size:13px; font-weight:700; min-height:32px;">
                            พักหน้าจอ ✕
                        </button>
                    </div>

                    <div class="vk-product-image-wrap">
                        ${p.image ? `<img src="${p.image}" alt="${Utils.escapeHTML(p.name)}">` : '<span class="material-symbols-rounded">inventory_2</span>'}
                    </div>

                    <div style="width:100%;">
                        <div class="vk-product-name">${Utils.escapeHTML(p.name)}</div>
                        <div class="vk-product-price">${Utils.formatCurrency(p.price)}</div>
                        <div class="vk-product-unit">ราคาต่อ 1 ${Utils.escapeHTML(unitLabel)} (แตะการ์ดเพื่อฟังซ้ำ 🔊)</div>
                    </div>

                    <div class="vk-product-badges">
                        ${p.location ? `<span class="vk-badge location">📍 จุดวาง: ${Utils.escapeHTML(p.location)}</span>` : ''}
                        ${comp && comp.hasWholesale ? `<span class="vk-badge wholesale">📦 ยกแพ็ค (${comp.wholesaleQty} ${Utils.escapeHTML(comp.unitLabel)}) ${Utils.formatCurrency(comp.wholesalePrice)}</span>` : ''}
                        <span class="vk-badge">คงเหลือ ${stock} ${Utils.escapeHTML(unitLabel)}</span>
                    </div>
                </div>
            `;
            return;
        }

        if (Array.isArray(vk.currentMatches) && vk.currentMatches.length > 1) {
            const list = vk.currentMatches;
            stage.innerHTML = `
                <div class="vk-multi-popup"
                    ontouchstart="App.pauseVoiceKioskCountdownOnTouch()"
                    ontouchmove="App.pauseVoiceKioskCountdownOnTouch()"
                    ontouchend="App.resumeVoiceKioskCountdownAfterTouch()"
                    onmousedown="App.pauseVoiceKioskCountdownOnTouch()"
                    onmouseup="App.resumeVoiceKioskCountdownAfterTouch()">
                    ${durationSec > 0 ? `
                        <div class="vk-popup-timer-bar">
                            <div id="vk-popup-timer-fill" class="vk-popup-timer-fill" style="width:100%;"></div>
                        </div>
                    ` : ''}
                    <div class="vk-multi-header">
                        <div class="vk-multi-title">
                            <span>📦 พบ “${Utils.escapeHTML(vk.currentMatchesTitle || vk.lastTranscript)}” (${list.length} รายการ)</span>
                        </div>
                        <div style="display:flex; align-items:center; gap:6px;">
                            <span id="vk-popup-sec-label" style="background:rgba(255,255,255,0.08); color:#cbd5e1; padding:4px 10px; border-radius:999px; font-size:12px; font-weight:700;">
                                ${durationSec > 0 ? `ค้างอีก ${vk.popupRemainingSec || durationSec} วิ` : '📌 ค้างตลอด'}
                            </span>
                            <button type="button" onclick="App.dismissVoiceKioskPopup()" style="background:rgba(255,255,255,0.12); color:#cbd5e1; border:none; border-radius:999px; padding:4px 11px; font-size:12.5px; font-weight:700; min-height:32px;">
                                ปิด ✕
                            </button>
                        </div>
                    </div>
                    <div style="font-size:12.5px; color:#94a3b8; margin-top:-4px;">
                        👆 เลื่อนขึ้น-ลงเพื่อดูสินค้าทั้งหมด (เวลานับถอยหลังจะหยุดอัตโนมัติขณะแตะเลื่อน) • แตะช่องสินค้าเพื่อดูเต็มจอและฟังราคา
                    </div>
                    <div class="vk-multi-scroll" onscroll="App.pauseVoiceKioskCountdownOnTouch(); App.resumeVoiceKioskCountdownAfterTouch();">
                        ${list.map(item => {
                            const unit = item.unitLabel || 'ชิ้น';
                            return `
                                <div class="vk-multi-item-card" onclick="App.selectVoiceKioskMatchById('${Utils.escapeHTML(item.id)}')">
                                    <div class="vk-multi-item-img">
                                        ${item.image ? `<img src="${item.image}" alt="${Utils.escapeHTML(item.name)}">` : '<span class="material-symbols-rounded">inventory_2</span>'}
                                    </div>
                                    <div class="vk-multi-item-name">${Utils.escapeHTML(item.name)}</div>
                                    <div class="vk-multi-item-price">${Utils.formatCurrency(item.price)}</div>
                                    <div class="vk-multi-item-meta">ต่อ ${Utils.escapeHTML(unit)} • เหลือ ${Number(item.stock) || 0}</div>
                                </div>
                            `;
                        }).join('')}
                    </div>
                </div>
            `;
            return;
        }

        if (vk.sleeping) {
            const autoWake = settings.voiceKioskAutoWakeMic !== false;
            stage.innerHTML = `
                <div class="vk-standby-card" onclick="App.wakeVoiceKiosk()">
                    <div class="vk-mic-orb sleeping">
                        <span class="material-symbols-rounded" style="font-size:54px;">battery_saver</span>
                    </div>
                    <h2 style="font-size:24px; font-weight:900; color:#fcd34d; margin-bottom:8px;">โหมดพักประหยัดแบตเตอรี่ (OLED)</h2>
                    <p style="font-size:15px; color:#94a3b8; line-height:1.5; margin-bottom:16px;">
                        ระบบตัดการทำงานตัวแปลงเสียงชั่วคราวเพื่อถนอมแบตเตอรี่สูงสุด<br>
                        ${autoWake ? '🗣️ <strong style="color:#4ade80;">พูดเสียงดังใกล้ไมค์เพื่อปลุกอัตโนมัติ</strong> หรือแตะหน้าจอที่ใดก็ได้' : '👆 <strong style="color:#fff;">แตะหน้าจอที่ใดก็ได้</strong> เพื่อกลับมาฟังเสียงทันที'}
                    </p>
                    <button type="button" class="primary-btn" style="background:#16a34a; border-radius:999px; padding:12px 28px; font-size:18px;">
                        🎙️ ปลุกให้เริ่มฟังทันที
                    </button>
                </div>
            `;
            return;
        }

        const sleepMin = Number.isFinite(Number(settings.voiceKioskSleepAfterMin)) ? Number(settings.voiceKioskSleepAfterMin) : 2;
        stage.innerHTML = `
            <div class="vk-standby-card" onclick="App.onVoiceKioskOrbClick()">
                <div id="vk-center-orb" class="vk-mic-orb ${(vk.listening || vk.iosDictationMode) ? 'listening' : ''}">
                    <span id="vk-center-orb-icon" class="material-symbols-rounded" style="font-size:56px;">${(vk.listening || vk.iosDictationMode) ? 'mic' : 'mic_off'}</span>
                </div>
                <h2 id="vk-center-heading" style="font-size:24px; font-weight:900; color:#f8fafc; margin-bottom:6px;">
                    ${vk.iosDictationMode ? 'กดรูปไมค์ 🎙️ บนคีย์บอร์ดมือถือแล้วพูดได้เลย' : (vk.listening ? 'พูดชื่อสินค้าเพื่อดูราคาได้เลย' : 'ไมค์หยุดพักอยู่ — แตะวงกลมเพื่อเริ่มฟัง')}
                </h2>
                <p style="font-size:15px; color:#94a3b8; line-height:1.45;">
                    เมื่อพูดชื่อสินค้าที่ตรงกับฐานข้อมูล ระบบจะเด้งป๊อปอัพ <strong>รูป + ราคาเต็มจอ</strong> ทันที<br>
                    และเมื่อพูดชื่อสินค้าใหม่ ระบบจะแสดงสินค้านั้นทับขึ้นมาอัตโนมัติ
                </p>
                <button type="button" onclick="event.stopPropagation(); App.focusVoiceKioskDictationInput();" style="margin-top:14px; background:#1e293b; color:#38bdf8; border:1.5px solid #0284c7; border-radius:999px; padding:8px 18px; font-size:14px; font-weight:800; display:inline-flex; align-items:center; gap:6px; cursor:pointer;">
                    <span class="material-symbols-rounded" style="font-size:20px;">keyboard_voice</span>
                    ใช้ไมค์คีย์บอร์ด iPhone / มือถือ (แม่นยำ 100%)
                </button>
                <div style="margin-top:10px; font-size:12px; color:#64748b; background:rgba(255,255,255,0.04); padding:5px 14px; border-radius:999px;">
                    🔋 พื้นหลังดำสนิทถนอมแบต • ${sleepMin > 0 ? `พักไมค์อัตโนมัติเมื่อเงียบครบ ${sleepMin} นาที` : 'เปิดฟังต่อเนื่องตลอด'}
                </div>
            </div>
        `;
    },

    renderVoiceKiosk: () => {
        const overlay = document.getElementById('voice-kiosk-overlay');
        if (!overlay) return;
        const vk = App.voiceKioskState;
        const settings = DB.getSettings();
        const speechMode = settings.voiceKioskSpeechMode || 'name_price';
        const popupDur = Number.isFinite(Number(settings.voiceKioskPopupDurationSec)) ? Number(settings.voiceKioskPopupDurationSec) : 8;
        const sleepMin = Number.isFinite(Number(settings.voiceKioskSleepAfterMin)) ? Number(settings.voiceKioskSleepAfterMin) : 2;
        const autoWake = settings.voiceKioskAutoWakeMic !== false;

        overlay.innerHTML = `
            <header class="vk-header">
                <div class="vk-title-group">
                    <div id="vk-status-pill" class="vk-status-pill ${vk.sleeping ? 'sleeping' : (vk.listening ? 'listening' : '')}">
                        <span class="vk-status-dot"></span>
                        ${vk.sleeping ? 'พักประหยัดแบต' : (vk.listening ? 'กำลังฟังชื่อสินค้า...' : 'พร้อมฟัง')}
                    </div>
                </div>
                <div class="vk-header-actions">
                    ${!vk.sleeping ? `
                        <button type="button" class="vk-btn-icon" onclick="App.enterVoiceKioskSleep()" title="กดเพื่อพักหน้าจอประหยัดแบตทันที">
                            <span class="material-symbols-rounded" style="font-size:19px;">bedtime</span> พักแบต
                        </button>
                    ` : `
                        <button type="button" class="vk-btn-icon active" onclick="App.wakeVoiceKiosk()">
                            <span class="material-symbols-rounded" style="font-size:19px;">mic</span> ปลุกไมค์
                        </button>
                    `}
                    <button type="button" class="vk-btn-icon ${vk.settingsOpen ? 'active' : ''}" onclick="App.toggleVoiceKioskSettings()">
                        <span class="material-symbols-rounded" style="font-size:19px;">tune</span> ตั้งค่า
                    </button>
                    <button type="button" class="vk-btn-icon vk-btn-close" onclick="App.closeVoiceKiosk()">
                        <span class="material-symbols-rounded" style="font-size:19px;">close</span> ออก
                    </button>
                </div>
            </header>

            ${vk.settingsOpen ? `
                <section class="vk-settings-drawer">
                    <div class="vk-setting-row">
                        <label>🔊 รูปแบบเสียงพูดตอบกลับ</label>
                        <div class="vk-chip-group">
                            <button type="button" class="vk-chip ${speechMode === 'name_price' ? 'active' : ''}" onclick="App.updateVoiceKioskSetting('voiceKioskSpeechMode', 'name_price')">พูดชื่อสินค้า + ราคา</button>
                            <button type="button" class="vk-chip ${speechMode === 'price_only' ? 'active' : ''}" onclick="App.updateVoiceKioskSetting('voiceKioskSpeechMode', 'price_only')">พูดเฉพาะราคา</button>
                            <button type="button" class="vk-chip ${speechMode === 'mute' ? 'active' : ''}" onclick="App.updateVoiceKioskSetting('voiceKioskSpeechMode', 'mute')">ไม่พูด (แสดงเฉพาะภาพ+ราคา)</button>
                        </div>
                    </div>

                    <div class="vk-setting-row">
                        <label>⏱️ ระยะเวลาแสดงป๊อปอัพสินค้า (เมื่อมีเสียงใหม่จะแสดงทับทันที)</label>
                        <div class="vk-chip-group">
                            ${[
                                [3, '3 วินาที'],
                                [5, '5 วินาที'],
                                [8, '8 วินาที'],
                                [15, '15 วินาที'],
                                [30, '30 วินาที'],
                                [0, '📌 แสดงค้างไว้ตลอด']
                            ].map(([sec, label]) => `
                                <button type="button" class="vk-chip ${popupDur === sec ? 'active' : ''}" onclick="App.updateVoiceKioskSetting('voiceKioskPopupDurationSec', ${sec})">${label}</button>
                            `).join('')}
                        </div>
                    </div>

                    <div class="vk-setting-row">
                        <label>🔋 พักไมค์ประหยัดแบตอัตโนมัติเมื่อไม่มีเสียงเรียก</label>
                        <div class="vk-chip-group">
                            ${[
                                [1, 'พักเมื่อเงียบ 1 นาที'],
                                [2, 'พักเมื่อเงียบ 2 นาที'],
                                [5, 'พักเมื่อเงียบ 5 นาที'],
                                [10, 'พักเมื่อเงียบ 10 นาที'],
                                [0, 'ไม่พัก (ฟังตลอดเวลา)']
                            ].map(([min, label]) => `
                                <button type="button" class="vk-chip ${sleepMin === min ? 'active' : ''}" onclick="App.updateVoiceKioskSetting('voiceKioskSleepAfterMin', ${min})">${label}</button>
                            `).join('')}
                        </div>
                    </div>

                    <div class="vk-setting-row">
                        <label>🗣️ ระบบปลุกไมค์อัตโนมัติจากโหมดประหยัดแบต</label>
                        <div class="vk-chip-group">
                            <button type="button" class="vk-chip ${autoWake ? 'active' : ''}" onclick="App.updateVoiceKioskSetting('voiceKioskAutoWakeMic', true)">เปิด (ได้ยินเสียงพูดแล้วปลุกเอง)</button>
                            <button type="button" class="vk-chip ${!autoWake ? 'active' : ''}" onclick="App.updateVoiceKioskSetting('voiceKioskAutoWakeMic', false)">ปิด (แตะหน้าจอเพื่อปลุกเท่านั้น - ประหยัดแบตสูงสุด)</button>
                        </div>
                    </div>
                </section>
            ` : ''}

            <main id="vk-stage" class="vk-stage"></main>

            <footer class="vk-footer">
                <div class="vk-transcript-bar">
                    <span id="vk-transcript-text" class="vk-transcript-text">
                        ${vk.lastTranscript ? `🎙️ ได้ยินล่าสุด: “${Utils.escapeHTML(vk.lastTranscript)}”` : '🎙️ รอฟังเสียงชื่อสินค้า...'}
                    </span>
                    ${vk.currentProduct ? `
                        <button type="button" class="vk-btn-icon" style="min-height:32px; padding:4px 10px; font-size:12px;" onclick="App.speakVoiceKioskProduct(App.voiceKioskState.currentProduct)">
                            🔊 พูดซ้ำ
                        </button>
                    ` : ''}
                </div>
                <form class="vk-manual-input-row" onsubmit="event.preventDefault(); const inp=document.getElementById('vk-manual-query'); if(inp && inp.value.trim()){ App.handleVoiceKioskTranscript(inp.value.trim(), true); inp.value=''; }">
                    <input id="vk-manual-query" type="search" placeholder="แตะตรงนี้แล้วกด 🎙️ บนคีย์บอร์ดมือถือ หรือพิมพ์ชื่อสินค้า..."
                        oninput="clearTimeout(App._vkInputTimer); const el=this; const v=el.value.trim(); if(v.length>=2){ App._vkInputTimer=setTimeout(()=>{ const m=App.matchProductFromVoiceTranscript(v); App.handleVoiceKioskTranscript(v, false); if(m){ el.value=''; } }, 450); }">
                    <button type="submit" class="primary-btn" style="padding:0 16px; border-radius:12px; font-size:14px; min-height:42px;">แสดงราคา</button>
                </form>
            </footer>
        `;

        App.renderVoiceKioskStage();
    }
};

// Global expose
window.App = App;

// EMERGENCY FIX: Robust Touch/Click Handler
window.handleParkInteraction = function (e) {
    // Critical: Prevent ghost clicks if touch fired
    if (e && e.type === 'touchstart') {
        e.preventDefault(); // Prevents mouse emulation
    }
    if (e && e.stopPropagation) e.stopPropagation();

    console.log('Park Interaction:', e ? e.type : 'manual');

    // 1. Force Close All Overlays (The "Nuclear" Close)
    const overlay = document.getElementById('modal-overlay');
    if (overlay) overlay.classList.add('hidden');

    document.querySelectorAll('.modal').forEach(m => {
        m.classList.add('hidden');
    });

    const cartPanel = document.getElementById('right-panel');
    const mobileOverlay = document.getElementById('mobile-cart-overlay');
    if (cartPanel) cartPanel.classList.remove('open');
    if (mobileOverlay) mobileOverlay.style.display = 'none';

    // 2. Trigger Logic Securely
    setTimeout(() => {
        // EMERGENCY POLYFILL: Force Utils.timeAgo if missing (Fixes Caching Issues)
        if (typeof Utils !== 'undefined' && !Utils.timeAgo) {
            console.warn('Polyfilling Utils.timeAgo');
            Utils.timeAgo = (timestamp) => {
                const seconds = Math.floor((new Date() - new Date(timestamp)) / 1000);
                if (seconds < 60) return Math.floor(seconds) + " วินาทีที่แล้ว";
                const minutes = Math.floor(seconds / 60);
                if (minutes < 60) return minutes + " นาทีที่แล้ว";
                const hours = Math.floor(minutes / 60);
                if (hours < 24) return hours + " ชม. ที่แล้ว";
                return Math.floor(hours / 24) + " วันที่แล้ว";
            };
        }

        if (typeof App !== 'undefined' && App.showParkedCartsModal) {
            App.showParkedCartsModal();
        } else {
            console.error('App not ready');
            window.location.reload();
        }
    }, 50);
};

document.addEventListener('DOMContentLoaded', App.init);
