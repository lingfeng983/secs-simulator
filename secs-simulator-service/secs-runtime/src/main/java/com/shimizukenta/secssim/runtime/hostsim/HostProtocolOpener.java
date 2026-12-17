package com.shimizukenta.secssim.runtime.hostsim;

import java.io.IOException;
import java.net.InetSocketAddress;

import com.shimizukenta.secssim.app.session.HsmsConnectionTarget;
import com.shimizukenta.secssim.app.session.Secs1Options;
import com.shimizukenta.secs.SecsCommunicator;
import com.shimizukenta.secs.hsmsss.HsmsSsCommunicator;
import com.shimizukenta.secs.hsmsss.HsmsSsCommunicatorConfig;
import com.shimizukenta.secs.hsmsss.HsmsSsProtocol;

/**
 * 主机模拟器按协议打开底层通信器（从 {@link HostSimulator} 拆出）。
 */
final class HostProtocolOpener {

    private HostProtocolOpener() {
    }

    /** 主动方 HSMS-SS 建链（主机侧 isEquip=false：发出的报文 R-bit 为 0）。 */
    static SecsCommunicator openHsms(HsmsConnectionTarget target) throws IOException {
        HsmsSsCommunicatorConfig config = new HsmsSsCommunicatorConfig();
        config.protocol(HsmsSsProtocol.ACTIVE);
        config.socketAddress(new InetSocketAddress(target.bindHost(), target.port()));
        config.deviceId(target.deviceId());
        config.isEquip(false);
        return HsmsSsCommunicator.open(config);
    }

    /**
     * 主动方 SECS-I over TCP 建链。
     *
     * <p>主机是连接方：连到设备的 SECS-I 接收端口，按 T1/T2/T4 与重试次数跑
     * ENQ/EOT/ACK/NAK 握手；isEquip=false 让 R-bit 为 0，isMaster 默认 true。</p>
     */
    static SecsCommunicator openSecs1(HsmsConnectionTarget target, Secs1Options options) throws IOException {
        com.shimizukenta.secs.secs1ontcpip.Secs1OnTcpIpCommunicatorConfig config =
                new com.shimizukenta.secs.secs1ontcpip.Secs1OnTcpIpCommunicatorConfig();
        config.socketAddress(new InetSocketAddress(target.bindHost(), target.port()));
        config.deviceId(target.deviceId());
        config.isEquip(false);
        config.isMaster(options.master());
        config.retry(options.retry());
        if (options.t1() != null) {
            config.timeout().t1(options.t1().floatValue());
        }
        if (options.t2() != null) {
            config.timeout().t2(options.t2().floatValue());
        }
        if (options.t4() != null) {
            config.timeout().t4(options.t4().floatValue());
        }
        return com.shimizukenta.secs.secs1ontcpip.Secs1OnTcpIpCommunicator.open(config);
    }
}
