import { ISheetMapper, parseBoolean, formatBoolean } from './mapper';
import { HeaderMap } from './header-map';
import { generateAutoId } from './validation-and-autoid';
import {
  PaymentMethod,
  StoreContact,
  BusinessHour,
  DeliveryConfiguration,
  DeliveryZone,
  StoreLocation,
  StorePolicy,
  DigitalService,
  Lead,
  StoreNotice,
  FeatureToggle,
  Product,
  Category,
  Order,
  OrderItem
} from '../../core/data/domain';
import { CanonicalSchemas } from './schema-definitions';

export class PaymentMethodMapper implements ISheetMapper<PaymentMethod> {
  sheetName = CanonicalSchemas.payment_methods.sheetName;
  requiredHeaders = CanonicalSchemas.payment_methods.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.payment_methods.requiredHeaders, ...CanonicalSchemas.payment_methods.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): PaymentMethod {
    const displayName = headerMap.getValue(rowValues, 'displayName') || headerMap.getValue(rowValues, 'name') || 'طريقة دفع';
    const rawId = headerMap.getValue(rowValues, 'id');
    const id = rawId && rawId.trim() ? rawId.trim() : generateAutoId('pay', displayName);
    const tenantId = headerMap.getValue(rowValues, 'tenantId') || 'tnt-41f0d530';
    const storeId = headerMap.getValue(rowValues, 'storeId') || 'str-2c6ad81f';
    const methodType = headerMap.getValue(rowValues, 'methodType') || headerMap.getValue(rowValues, 'type') || 'wallet';
    const accountDetails = headerMap.getValue(rowValues, 'accountDetails') || '';
    const isActiveStr = headerMap.getValue(rowValues, 'isActive') || headerMap.getValue(rowValues, 'enabled') || 'TRUE';
    const displayOrderStr = headerMap.getValue(rowValues, 'displayOrder') || '1';
    const createdAtStr = headerMap.getValue(rowValues, 'createdAt') || new Date().toISOString();
    const updatedAtStr = headerMap.getValue(rowValues, 'updatedAt') || new Date().toISOString();

    return {
      id,
      tenantId,
      storeId,
      methodType,
      displayName,
      accountDetails,
      isActive: parseBoolean(isActiveStr),
      displayOrder: parseInt(displayOrderStr, 10) || 1,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: PaymentMethod, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      methodType: entity.methodType,
      displayName: entity.displayName,
      accountDetails: entity.accountDetails || '',
      isActive: formatBoolean(entity.isActive),
      displayOrder: entity.displayOrder.toString(),
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: PaymentMethod): string {
    return entity.id;
  }
}

export class StoreContactMapper implements ISheetMapper<StoreContact> {
  sheetName = CanonicalSchemas.store_contacts.sheetName;
  requiredHeaders = CanonicalSchemas.store_contacts.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.store_contacts.requiredHeaders, ...CanonicalSchemas.store_contacts.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): StoreContact {
    const channelType = headerMap.getValue(rowValues, 'channelType') || headerMap.getValue(rowValues, 'type') || 'whatsapp';
    const contactValue = headerMap.getValue(rowValues, 'contactValue') || headerMap.getValue(rowValues, 'value') || '';
    const rawId = headerMap.getValue(rowValues, 'id');
    const id = rawId && rawId.trim() ? rawId.trim() : generateAutoId('cnt', channelType);
    const tenantId = headerMap.getValue(rowValues, 'tenantId') || 'tnt-41f0d530';
    const storeId = headerMap.getValue(rowValues, 'storeId') || 'str-2c6ad81f';
    const isActiveStr = headerMap.getValue(rowValues, 'isActive') || headerMap.getValue(rowValues, 'enabled') || 'TRUE';
    const displayOrderStr = headerMap.getValue(rowValues, 'displayOrder') || '1';
    const createdAtStr = headerMap.getValue(rowValues, 'createdAt') || new Date().toISOString();
    const updatedAtStr = headerMap.getValue(rowValues, 'updatedAt') || new Date().toISOString();

    return {
      id,
      tenantId,
      storeId,
      channelType,
      contactValue,
      isActive: parseBoolean(isActiveStr),
      displayOrder: parseInt(displayOrderStr, 10) || 1,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: StoreContact, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      channelType: entity.channelType,
      contactValue: entity.contactValue,
      isActive: formatBoolean(entity.isActive),
      displayOrder: entity.displayOrder.toString(),
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: StoreContact): string {
    return entity.id;
  }
}

export class BusinessHourMapper implements ISheetMapper<BusinessHour> {
  sheetName = CanonicalSchemas.business_hours.sheetName;
  requiredHeaders = CanonicalSchemas.business_hours.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.business_hours.requiredHeaders, ...CanonicalSchemas.business_hours.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): BusinessHour {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const dayOfWeek = headerMap.requireValue(rowValues, 'dayOfWeek');
    const isClosedStr = headerMap.requireValue(rowValues, 'isClosed');
    const is24HoursStr = headerMap.getValue(rowValues, 'is24Hours') || 'false';
    const shiftsStr = headerMap.getValue(rowValues, 'shifts') || '';
    const openingTime = headerMap.getValue(rowValues, 'openingTime') || '';
    const closingTime = headerMap.getValue(rowValues, 'closingTime') || '';
    const timezone = headerMap.getValue(rowValues, 'timezone') || 'Asia/Aden';
    const isActiveStr = headerMap.getValue(rowValues, 'isActive') || 'true';
    const displayOrderStr = headerMap.getValue(rowValues, 'displayOrder') || '1';
    const notes = headerMap.getValue(rowValues, 'notes') || '';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      dayOfWeek,
      isClosed: parseBoolean(isClosedStr),
      is24Hours: parseBoolean(is24HoursStr),
      shifts: shiftsStr,
      openingTime,
      closingTime,
      timezone,
      isActive: parseBoolean(isActiveStr),
      displayOrder: parseInt(displayOrderStr, 10) || 1,
      notes,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: BusinessHour, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      dayOfWeek: entity.dayOfWeek,
      isClosed: formatBoolean(entity.isClosed),
      is24Hours: formatBoolean(!!entity.is24Hours),
      shifts: typeof entity.shifts === 'string' ? entity.shifts : JSON.stringify(entity.shifts || []),
      openingTime: entity.openingTime || '',
      closingTime: entity.closingTime || '',
      timezone: entity.timezone || 'Asia/Aden',
      isActive: formatBoolean(entity.isActive !== false),
      displayOrder: (entity.displayOrder || 1).toString(),
      notes: entity.notes || '',
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: BusinessHour): string {
    return entity.id;
  }
}

export class DeliveryConfigurationMapper implements ISheetMapper<DeliveryConfiguration> {
  sheetName = CanonicalSchemas.delivery_configuration.sheetName;
  requiredHeaders = CanonicalSchemas.delivery_configuration.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.delivery_configuration.requiredHeaders, ...CanonicalSchemas.delivery_configuration.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): DeliveryConfiguration {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const isEnabledStr = headerMap.requireValue(rowValues, 'isEnabled');
    const deliveryAreas = headerMap.getValue(rowValues, 'deliveryAreas') || '';
    const deliveryFeeStr = headerMap.getValue(rowValues, 'deliveryFee') || '0';
    const currency = headerMap.getValue(rowValues, 'currency') || 'YER';
    const minAmountStr = headerMap.getValue(rowValues, 'minimumOrderAmount') || headerMap.getValue(rowValues, 'minimumOrder') || '0';
    const estMinutes = headerMap.getValue(rowValues, 'estimatedDeliveryMinutes') || headerMap.getValue(rowValues, 'estimatedDelivery') || '';
    const codStr = headerMap.getValue(rowValues, 'cashOnDeliveryEnabled') || 'true';
    const notes = headerMap.getValue(rowValues, 'notes') || '';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      isEnabled: parseBoolean(isEnabledStr),
      deliveryAreas,
      deliveryFee: parseFloat(deliveryFeeStr) || 0,
      currency,
      minimumOrderAmount: parseFloat(minAmountStr) || 0,
      estimatedDeliveryMinutes: estMinutes,
      cashOnDeliveryEnabled: parseBoolean(codStr),
      notes,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: DeliveryConfiguration, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      isEnabled: formatBoolean(entity.isEnabled),
      deliveryAreas: entity.deliveryAreas || '',
      deliveryFee: (entity.deliveryFee || 0).toString(),
      currency: entity.currency || 'YER',
      minimumOrderAmount: (entity.minimumOrderAmount || 0).toString(),
      estimatedDeliveryMinutes: (entity.estimatedDeliveryMinutes || '').toString(),
      cashOnDeliveryEnabled: formatBoolean(entity.cashOnDeliveryEnabled !== false),
      notes: entity.notes || '',
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: DeliveryConfiguration): string {
    return entity.id;
  }
}

export class DeliveryZoneMapper implements ISheetMapper<DeliveryZone> {
  sheetName = CanonicalSchemas.delivery_zones.sheetName;
  requiredHeaders = CanonicalSchemas.delivery_zones.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.delivery_zones.requiredHeaders, ...CanonicalSchemas.delivery_zones.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): DeliveryZone {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const name = headerMap.requireValue(rowValues, 'name');
    const isActiveStr = headerMap.requireValue(rowValues, 'isActive');
    const displayOrderStr = headerMap.requireValue(rowValues, 'displayOrder');
    const deliveryFeeStr = headerMap.getValue(rowValues, 'deliveryFee') || '0';
    const currency = headerMap.getValue(rowValues, 'currency') || 'YER';
    const estMinutes = headerMap.getValue(rowValues, 'estimatedDeliveryMinutes') || '';
    const country = headerMap.getValue(rowValues, 'country') || '';
    const city = headerMap.getValue(rowValues, 'city') || '';
    const district = headerMap.getValue(rowValues, 'district') || '';
    const centerLat = headerMap.getValue(rowValues, 'centerLat') || '';
    const centerLng = headerMap.getValue(rowValues, 'centerLng') || '';
    const radiusKm = headerMap.getValue(rowValues, 'radiusKm') || '';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      name,
      isActive: parseBoolean(isActiveStr),
      displayOrder: parseInt(displayOrderStr, 10) || 1,
      deliveryFee: parseFloat(deliveryFeeStr) || 0,
      currency,
      estimatedDeliveryMinutes: estMinutes,
      country,
      city,
      district,
      centerLat: centerLat ? parseFloat(centerLat) : undefined,
      centerLng: centerLng ? parseFloat(centerLng) : undefined,
      radiusKm: radiusKm ? parseFloat(radiusKm) : undefined,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: DeliveryZone, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      name: entity.name,
      isActive: formatBoolean(entity.isActive),
      displayOrder: entity.displayOrder.toString(),
      deliveryFee: (entity.deliveryFee || 0).toString(),
      currency: entity.currency || 'YER',
      estimatedDeliveryMinutes: (entity.estimatedDeliveryMinutes || '').toString(),
      country: entity.country || '',
      city: entity.city || '',
      district: entity.district || '',
      centerLat: entity.centerLat !== undefined ? entity.centerLat.toString() : '',
      centerLng: entity.centerLng !== undefined ? entity.centerLng.toString() : '',
      radiusKm: entity.radiusKm !== undefined ? entity.radiusKm.toString() : '',
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: DeliveryZone): string {
    return entity.id;
  }
}

export class StoreLocationMapper implements ISheetMapper<StoreLocation> {
  sheetName = CanonicalSchemas.store_locations.sheetName;
  requiredHeaders = CanonicalSchemas.store_locations.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.store_locations.requiredHeaders, ...CanonicalSchemas.store_locations.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): StoreLocation {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const address = headerMap.requireValue(rowValues, 'address');
    const isActiveStr = headerMap.requireValue(rowValues, 'isActive');
    const name = headerMap.getValue(rowValues, 'name') || '';
    const googleMapsUrl = headerMap.getValue(rowValues, 'googleMapsUrl') || headerMap.getValue(rowValues, 'mapUrl') || '';
    const lat = headerMap.getValue(rowValues, 'latitude') || '';
    const lng = headerMap.getValue(rowValues, 'longitude') || '';
    const radiusKm = headerMap.getValue(rowValues, 'radiusKm') || '';
    const displayOrderStr = headerMap.getValue(rowValues, 'displayOrder') || '1';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      name,
      address,
      googleMapsUrl,
      latitude: lat ? parseFloat(lat) : undefined,
      longitude: lng ? parseFloat(lng) : undefined,
      radiusKm: radiusKm ? parseFloat(radiusKm) : undefined,
      isActive: parseBoolean(isActiveStr),
      displayOrder: parseInt(displayOrderStr, 10) || 1,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: StoreLocation, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      name: entity.name || '',
      address: entity.address,
      googleMapsUrl: entity.googleMapsUrl || '',
      latitude: entity.latitude !== undefined ? entity.latitude.toString() : '',
      longitude: entity.longitude !== undefined ? entity.longitude.toString() : '',
      radiusKm: entity.radiusKm !== undefined ? entity.radiusKm.toString() : '',
      isActive: formatBoolean(entity.isActive),
      displayOrder: (entity.displayOrder || 1).toString(),
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: StoreLocation): string {
    return entity.id;
  }
}

export class StorePolicyMapper implements ISheetMapper<StorePolicy> {
  sheetName = CanonicalSchemas.store_policies.sheetName;
  requiredHeaders = CanonicalSchemas.store_policies.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.store_policies.requiredHeaders, ...CanonicalSchemas.store_policies.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): StorePolicy {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const policyType = headerMap.requireValue(rowValues, 'policyType');
    const title = headerMap.requireValue(rowValues, 'title');
    const content = headerMap.requireValue(rowValues, 'content');
    const isActiveStr = headerMap.requireValue(rowValues, 'isActive');
    const displayOrderStr = headerMap.requireValue(rowValues, 'displayOrder');
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      policyType,
      title,
      content,
      isActive: parseBoolean(isActiveStr),
      displayOrder: parseInt(displayOrderStr, 10) || 1,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: StorePolicy, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      policyType: entity.policyType,
      title: entity.title,
      content: entity.content,
      isActive: formatBoolean(entity.isActive),
      displayOrder: entity.displayOrder.toString(),
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: StorePolicy): string {
    return entity.id;
  }
}

export class DigitalServiceMapper implements ISheetMapper<DigitalService> {
  sheetName = CanonicalSchemas.digital_services.sheetName;
  requiredHeaders = CanonicalSchemas.digital_services.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.digital_services.requiredHeaders, ...CanonicalSchemas.digital_services.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): DigitalService {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const name = headerMap.requireValue(rowValues, 'name');
    const serviceType = headerMap.requireValue(rowValues, 'serviceType');
    const isActiveStr = headerMap.requireValue(rowValues, 'isActive');
    const displayOrderStr = headerMap.requireValue(rowValues, 'displayOrder');
    const description = headerMap.getValue(rowValues, 'description') || '';
    const metadata = headerMap.getValue(rowValues, 'metadata') || '';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      name,
      serviceType,
      description,
      metadata,
      isActive: parseBoolean(isActiveStr),
      displayOrder: parseInt(displayOrderStr, 10) || 1,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: DigitalService, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      name: entity.name,
      serviceType: entity.serviceType,
      description: entity.description || '',
      metadata: typeof entity.metadata === 'string' ? entity.metadata : JSON.stringify(entity.metadata || {}),
      isActive: formatBoolean(entity.isActive),
      displayOrder: entity.displayOrder.toString(),
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: DigitalService): string {
    return entity.id;
  }
}

export class LeadMapper implements ISheetMapper<Lead> {
  sheetName = CanonicalSchemas.leads.sheetName;
  requiredHeaders = CanonicalSchemas.leads.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.leads.requiredHeaders, ...CanonicalSchemas.leads.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): Lead {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const name = headerMap.requireValue(rowValues, 'name');
    const phone = headerMap.requireValue(rowValues, 'phone');
    const status = headerMap.requireValue(rowValues, 'status');
    const email = headerMap.getValue(rowValues, 'email') || '';
    const businessType = headerMap.getValue(rowValues, 'businessType') || '';
    const requestedService = headerMap.getValue(rowValues, 'requestedService') || '';
    const branchCountStr = headerMap.getValue(rowValues, 'branchCount') || '0';
    const currentSystem = headerMap.getValue(rowValues, 'currentSystem') || '';
    const customerNeed = headerMap.getValue(rowValues, 'customerNeed') || '';
    const source = headerMap.getValue(rowValues, 'source') || 'HANEEN_AGENT';
    const notes = headerMap.getValue(rowValues, 'notes') || '';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      name,
      phone,
      email,
      businessType,
      requestedService,
      branchCount: parseInt(branchCountStr, 10) || 0,
      currentSystem,
      customerNeed,
      status,
      source,
      notes,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: Lead, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      name: entity.name,
      phone: entity.phone,
      status: entity.status,
      email: entity.email || '',
      businessType: entity.businessType || '',
      requestedService: entity.requestedService || '',
      branchCount: (entity.branchCount || 0).toString(),
      currentSystem: entity.currentSystem || '',
      customerNeed: entity.customerNeed || '',
      source: entity.source || 'HANEEN_AGENT',
      notes: entity.notes || '',
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: Lead): string {
    return entity.id;
  }
}

export class StoreNoticeMapper implements ISheetMapper<StoreNotice> {
  sheetName = CanonicalSchemas.store_notices.sheetName;
  requiredHeaders = CanonicalSchemas.store_notices.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.store_notices.requiredHeaders, ...CanonicalSchemas.store_notices.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): StoreNotice {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const title = headerMap.requireValue(rowValues, 'title');
    const content = headerMap.requireValue(rowValues, 'content');
    const isActiveStr = headerMap.requireValue(rowValues, 'isActive');
    const displayOrderStr = headerMap.requireValue(rowValues, 'displayOrder');
    const imageUrl = headerMap.getValue(rowValues, 'imageUrl') || '';
    const validFromStr = headerMap.getValue(rowValues, 'validFrom') || '';
    const validUntilStr = headerMap.getValue(rowValues, 'validUntil') || '';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      title,
      content,
      imageUrl,
      isActive: parseBoolean(isActiveStr),
      displayOrder: parseInt(displayOrderStr, 10) || 1,
      validFrom: validFromStr ? new Date(validFromStr) : undefined,
      validUntil: validUntilStr ? new Date(validUntilStr) : undefined,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: StoreNotice, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      title: entity.title,
      content: entity.content,
      imageUrl: entity.imageUrl || '',
      isActive: formatBoolean(entity.isActive),
      displayOrder: entity.displayOrder.toString(),
      validFrom: entity.validFrom ? entity.validFrom.toISOString() : '',
      validUntil: entity.validUntil ? entity.validUntil.toISOString() : '',
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: StoreNotice): string {
    return entity.id;
  }
}

export class FeatureToggleMapper implements ISheetMapper<FeatureToggle> {
  sheetName = CanonicalSchemas.feature_toggles.sheetName;
  requiredHeaders = CanonicalSchemas.feature_toggles.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.feature_toggles.requiredHeaders, ...CanonicalSchemas.feature_toggles.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): FeatureToggle {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const key = headerMap.requireValue(rowValues, 'key');
    const isEnabledStr = headerMap.requireValue(rowValues, 'isEnabled');
    const metadata = headerMap.getValue(rowValues, 'metadata') || '';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    return {
      id,
      tenantId,
      storeId,
      key,
      isEnabled: parseBoolean(isEnabledStr),
      metadata,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: FeatureToggle, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      key: entity.key,
      isEnabled: formatBoolean(entity.isEnabled),
      metadata: typeof entity.metadata === 'string' ? entity.metadata : JSON.stringify(entity.metadata || {}),
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: FeatureToggle): string {
    return entity.id;
  }
}

export class CategoryMapper implements ISheetMapper<Category> {
  sheetName = CanonicalSchemas.categories.sheetName;
  requiredHeaders = CanonicalSchemas.categories.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.categories.requiredHeaders, ...CanonicalSchemas.categories.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): Category {
    const name = headerMap.getValue(rowValues, 'name') || 'تصنيف جديد';
    const rawId = headerMap.getValue(rowValues, 'id');
    const id = rawId && rawId.trim() ? rawId.trim() : generateAutoId('cat', name);
    const tenantId = headerMap.getValue(rowValues, 'tenantId') || 'tnt-41f0d530';
    const storeId = headerMap.getValue(rowValues, 'storeId') || 'str-2c6ad81f';
    const description = headerMap.getValue(rowValues, 'description') || '';

    return {
      id,
      tenantId,
      storeId,
      name,
      description
    };
  }

  toRow(entity: Category, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      name: entity.name,
      description: entity.description || ''
    });
  }

  getId(entity: Category): string {
    return entity.id;
  }
}

export class ProductMapper implements ISheetMapper<Product> {
  sheetName = CanonicalSchemas.products.sheetName;
  requiredHeaders = CanonicalSchemas.products.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.products.requiredHeaders, ...CanonicalSchemas.products.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): Product {
    const name = headerMap.getValue(rowValues, 'name') || 'منتج جديد';
    const rawId = headerMap.getValue(rowValues, 'id');
    const id = rawId && rawId.trim() ? rawId.trim() : generateAutoId('prod', name);
    const tenantId = headerMap.getValue(rowValues, 'tenantId') || 'tnt-41f0d530';
    const storeId = headerMap.getValue(rowValues, 'storeId') || 'str-2c6ad81f';
    const priceStr = headerMap.getValue(rowValues, 'price') || '0';
    const currencyRaw = headerMap.getValue(rowValues, 'currency') || 'YER';
    const currency = ['YER', 'SAR', 'USD'].includes(currencyRaw.trim().toUpperCase()) ? currencyRaw.trim().toUpperCase() : 'YER';
    const inStockStr = headerMap.getValue(rowValues, 'inStock') || 'true';
    const description = headerMap.getValue(rowValues, 'description') || '';
    const categoryId = headerMap.getValue(rowValues, 'categoryId') || '';
    const quantityStr = headerMap.getValue(rowValues, 'quantity') || headerMap.getValue(rowValues, 'inventoryCount') || '0';
    const createdAtStr = headerMap.getValue(rowValues, 'createdAt') || new Date().toISOString();
    const updatedAtStr = headerMap.getValue(rowValues, 'updatedAt') || new Date().toISOString();

    return {
      id,
      tenantId,
      storeId,
      name,
      description,
      price: parseFloat(priceStr) || 0,
      currency,
      inStock: parseBoolean(inStockStr),
      inventoryCount: parseInt(quantityStr, 10) || 0,
      categoryId,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: Product, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      name: entity.name,
      price: entity.price.toString(),
      currency: entity.currency || 'YER',
      inStock: formatBoolean(entity.inStock),
      description: entity.description || '',
      categoryId: entity.categoryId || '',
      quantity: (entity.inventoryCount || 0).toString(),
      createdAt: entity.createdAt.toISOString(),
      updatedAt: entity.updatedAt.toISOString()
    });
  }

  getId(entity: Product): string {
    return entity.id;
  }
}

export class OrderMapper implements ISheetMapper<Order> {
  sheetName = CanonicalSchemas.orders.sheetName;
  requiredHeaders = CanonicalSchemas.orders.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.orders.requiredHeaders, ...CanonicalSchemas.orders.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): Order {
    const id = headerMap.requireValue(rowValues, 'id');
    const tenantId = headerMap.requireValue(rowValues, 'tenantId');
    const storeId = headerMap.requireValue(rowValues, 'storeId');
    const customerId = headerMap.requireValue(rowValues, 'customerId');
    const totalAmountStr = headerMap.requireValue(rowValues, 'totalAmount');
    const currency = headerMap.getValue(rowValues, 'currency') || 'YER';
    const status = headerMap.requireValue(rowValues, 'status');
    const subtotalStr = headerMap.getValue(rowValues, 'subtotal') || '0';
    const deliveryFeeStr = headerMap.getValue(rowValues, 'deliveryFee') || '0';
    const paymentMethodId = headerMap.getValue(rowValues, 'paymentMethodId') || '';
    const paymentMethodName = headerMap.getValue(rowValues, 'paymentMethodName') || '';
    const paymentStatus = headerMap.getValue(rowValues, 'paymentStatus') || 'UNPAID';
    const deliveryAddress = headerMap.getValue(rowValues, 'deliveryAddress') || '';
    const customerPhone = headerMap.getValue(rowValues, 'customerPhone') || '';
    const customerName = headerMap.getValue(rowValues, 'customerName') || headerMap.getValue(rowValues, 'name') || '';
    const notes = headerMap.getValue(rowValues, 'notes') || '';
    const cancellationReason = headerMap.getValue(rowValues, 'cancellationReason') || '';
    const cancelledBy = headerMap.getValue(rowValues, 'cancelledBy') || '';
    const cancelledAtStr = headerMap.getValue(rowValues, 'cancelledAt') || '';
    const createdAtStr = headerMap.requireValue(rowValues, 'createdAt');
    const updatedAtStr = headerMap.requireValue(rowValues, 'updatedAt');

    const totalAmount = parseFloat(totalAmountStr) || 0;

    return {
      id,
      tenantId,
      storeId,
      customerId,
      customerName,
      customerPhone,
      items: [],
      subtotal: parseFloat(subtotalStr) || totalAmount,
      deliveryFee: parseFloat(deliveryFeeStr) || 0,
      totalAmount,
      total: totalAmount,
      currency,
      status: status as any,
      paymentMethodId,
      paymentMethodName,
      paymentStatus: paymentStatus as any,
      deliveryAddress,
      notes,
      cancellationReason: cancellationReason || undefined,
      cancelledBy: cancelledBy || undefined,
      cancelledAt: cancelledAtStr ? new Date(cancelledAtStr) : undefined,
      createdAt: new Date(createdAtStr),
      updatedAt: new Date(updatedAtStr)
    };
  }

  toRow(entity: Order, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id,
      tenantId: entity.tenantId,
      storeId: entity.storeId,
      customerId: entity.customerId,
      totalAmount: (entity.totalAmount || entity.total || 0).toString(),
      currency: entity.currency || 'YER',
      status: entity.status,
      subtotal: (entity.subtotal || 0).toString(),
      deliveryFee: (entity.deliveryFee || 0).toString(),
      paymentMethodId: entity.paymentMethodId || '',
      paymentMethodName: entity.paymentMethodName || '',
      paymentStatus: entity.paymentStatus || 'UNPAID',
      deliveryAddress: entity.deliveryAddress || '',
      customerName: entity.customerName || '',
      customerPhone: entity.customerPhone || '',
      notes: entity.notes || '',
      cancellationReason: entity.cancellationReason || '',
      cancelledBy: entity.cancelledBy || '',
      cancelledAt: entity.cancelledAt ? (typeof entity.cancelledAt === 'string' ? entity.cancelledAt : entity.cancelledAt.toISOString()) : '',
      createdAt: entity.createdAt instanceof Date ? entity.createdAt.toISOString() : new Date(entity.createdAt).toISOString(),
      updatedAt: entity.updatedAt instanceof Date ? entity.updatedAt.toISOString() : new Date(entity.updatedAt).toISOString()
    });
  }

  getId(entity: Order): string {
    return entity.id;
  }
}

export class OrderItemMapper implements ISheetMapper<OrderItem> {
  sheetName = CanonicalSchemas.order_items.sheetName;
  requiredHeaders = CanonicalSchemas.order_items.requiredHeaders;
  defaultHeaders = [...CanonicalSchemas.order_items.requiredHeaders, ...CanonicalSchemas.order_items.optionalHeaders];

  fromRow(rowValues: string[], headerMap: HeaderMap): OrderItem {
    const rawId = headerMap.getValue(rowValues, 'id');
    const orderId = headerMap.getValue(rowValues, 'orderId') || '';
    const productId = headerMap.getValue(rowValues, 'productId') || '';
    const productName = headerMap.getValue(rowValues, 'productNameSnapshot') || headerMap.getValue(rowValues, 'productName') || '';
    const quantityStr = headerMap.getValue(rowValues, 'quantity') || '1';
    const unitPriceStr = headerMap.getValue(rowValues, 'unitPriceSnapshot') || headerMap.getValue(rowValues, 'unitPrice') || '0';
    const totalPriceStr = headerMap.getValue(rowValues, 'totalPrice') || headerMap.getValue(rowValues, 'subtotal') || '0';

    const unitPrice = parseFloat(unitPriceStr) || 0;
    const quantity = parseInt(quantityStr, 10) || 1;
    const totalPrice = parseFloat(totalPriceStr) || (unitPrice * quantity);

    return {
      id: rawId || `item-${Date.now()}`,
      orderId,
      productId,
      productNameSnapshot: productName,
      productName,
      quantity,
      unitPriceSnapshot: unitPrice,
      unitPrice,
      totalPrice,
      subtotal: totalPrice
    };
  }

  toRow(entity: OrderItem, headerMap: HeaderMap): string[] {
    return headerMap.buildRow({
      id: entity.id || `item-${Date.now()}`,
      orderId: entity.orderId || '',
      productId: entity.productId,
      productNameSnapshot: entity.productNameSnapshot || entity.productName || '',
      quantity: entity.quantity.toString(),
      unitPriceSnapshot: (entity.unitPriceSnapshot ?? entity.unitPrice ?? 0).toString(),
      unitPrice: (entity.unitPrice ?? entity.unitPriceSnapshot ?? 0).toString(),
      totalPrice: (entity.totalPrice ?? entity.subtotal ?? 0).toString()
    });
  }

  getId(entity: OrderItem): string {
    return entity.id || `${entity.orderId}-${entity.productId}`;
  }
}
